/**
 * Native Plover HID reader (plover_hid), Linux backend
 * -------------------------------------
 * Reads Plover HID steno keyboards through the kernel's hidraw interface: no
 * browser permission, no device picker, no Python HID package. Walks
 * /sys/class/hidraw, parses each report descriptor and keeps the devices whose
 * top-level Application collection has usage page 0xFF50 / usage 0x4C56 ("LV",
 * plover/machine/plover_hid.py). Opens /dev/hidrawN and returns its raw input
 * reports (report ID 0x50 + 8 bytes). Chording stays in the caller; this file
 * only enumerates, opens and reads.
 *
 * C ABI (ctypes, see app/logic/plover_hid.py):
 *   int   phid_scan(char *out, int cap)        UTF-8 JSON array of matching devices;
 *                                              returns the count, or -(bytes needed) if cap is short
 *   void *phid_open(const char *path)          "/dev/hidrawN" from phid_scan; NULL on failure
 *   int   phid_read(void *h, unsigned char *buf, int cap, int timeout_ms)
 *                                              bytes of one report (ID first), 0 on timeout,
 *                                              -1 when the device is gone or failed
 *   void  phid_close(void *h)
 *   int   phid_last_error(void)                errno of the last failure on this thread
 *
 * Notes:
 *   - hidraw returns each report with its report ID as the first byte (no byte is
 *     added here). The kernel queues reports between reads, so a caller that polls
 *     every 200 ms loses no report.
 *   - /dev/hidrawN is root-only by default. Non-root use needs a udev rule, for
 *     example in /etc/udev/rules.d/99-plover-hid.rules:
 *       KERNEL=="hidraw*", ATTRS{idVendor}=="feed", TAG+="uaccess"
 *     then run `sudo udevadm control --reload && sudo udevadm trigger` and replug.
 *     MODE="0666" also works but lets every local user read the keyboard.
 *   - report_len is computed from the descriptor (input bits of report ID 0x50,
 *     plus the ID byte); it falls back to 9 when the descriptor has no 0x50 input.
 *
 * Compilation & Tools Reference (Linux x64):
 *   Zig cross-compile from Windows (the build used for the shipped file, 10096 bytes, stripped):
 *     zig cc -target x86_64-linux-gnu -shared -fPIC -O2 -s -std=c11 -Wall -Wextra -DPLOVER_HID_DLL plover_hid_linux.c -o ..\plover_hid-linux-x64.so
 *   CLI build with the same zig (non-DLL build, for checking real hardware):
 *     zig cc -target x86_64-linux-gnu -O2 -s -std=c11 -Wall -Wextra plover_hid_linux.c -o plover_hid
 *     plover_hid list               print the matching devices as JSON
 *     plover_hid watch [seconds]    print every report from every device (default 10 s)
 *   GCC on Linux (not run in the Windows build; the same source was checked with GCC under WSL):
 *     gcc -shared -fPIC -O2 -s -std=c11 -Wall -Wextra -DPLOVER_HID_DLL plover_hid_linux.c -o plover_hid-linux-x64.so
 *     gcc -O2 -s -std=c11 -Wall -Wextra plover_hid_linux.c -o plover_hid
 */

#define _GNU_SOURCE /* realpath, O_CLOEXEC and clock_gettime under -std=c11 on glibc */

#ifndef __linux__
#error "plover_hid_linux.c is the Linux hidraw backend; other platforms need their own"
#endif

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#ifdef PLOVER_HID_DLL
#define PHID_API __attribute__((visibility("default")))
#else
#define PHID_API
#endif

#define PHID_USAGE_PAGE 0xFF50u
#define PHID_USAGE 0x4C56u
#define PHID_REPORT_ID 0x50u
#define PHID_REPORT_LEN_DEFAULT 9 /* 0x50 + 8 data bytes */
#define PHID_SYS_HIDRAW "/sys/class/hidraw"

/* Per thread: each device has its own reader thread. */
static _Thread_local int g_last_error = 0;

typedef struct {
    int fd;
} PhidHandle;

typedef struct {
    char path[300];           /* "/dev/hidrawN" */
    unsigned long vendor, product;
    char name[256], maker[256], serial[256];
    int report_len;
} PhidInfo;

/* --- small JSON writer ------------------------------------------------- */

typedef struct { char *out; int cap; int len; } Json;

#define JRAW(j, lit) json_raw((j), (lit), (int)sizeof(lit) - 1)

static void json_raw(Json *j, const char *s, int n) {
    if (j->out && j->len + n < j->cap) memcpy(j->out + j->len, s, (size_t)n);
    j->len += n;
}

/* Length of the valid UTF-8 sequence at s (1..4 bytes), or 0 when s is not valid UTF-8 there. */
static size_t utf8_seq_len(const unsigned char *s, size_t left) {
    unsigned char c = s[0];
    size_t len;
    if (c < 0x80) return 1;
    if (c >= 0xC2 && c <= 0xDF) len = 2;
    else if (c >= 0xE0 && c <= 0xEF) len = 3;
    else if (c >= 0xF0 && c <= 0xF4) len = 4;
    else return 0;
    if (left < len) return 0;
    for (size_t k = 1; k < len; k++)
        if ((s[k] & 0xC0) != 0x80) return 0;
    if (len == 3 && c == 0xE0 && s[1] < 0xA0) return 0; /* overlong */
    if (len == 3 && c == 0xED && s[1] >= 0xA0) return 0; /* surrogate */
    if (len == 4 && c == 0xF0 && s[1] < 0x90) return 0; /* overlong */
    if (len == 4 && c == 0xF4 && s[1] >= 0x90) return 0; /* above U+10FFFF */
    return len;
}

/* sysfs text is not guaranteed to be UTF-8, so invalid bytes become '?'. */
static void json_str(Json *j, const char *s, size_t n) {
    const unsigned char *p = (const unsigned char *)s;
    char esc[8];
    json_raw(j, "\"", 1);
    for (size_t i = 0; i < n;) {
        unsigned char c = p[i];
        if (c == '"' || c == '\\') {
            esc[0] = '\\';
            esc[1] = (char)c;
            json_raw(j, esc, 2);
            i++;
        } else if (c < 0x20) {
            snprintf(esc, sizeof esc, "\\u%04x", c);
            json_raw(j, esc, 6);
            i++;
        } else if (c < 0x80) {
            json_raw(j, (const char *)&c, 1);
            i++;
        } else {
            size_t k = utf8_seq_len(p + i, n - i);
            if (!k) {
                json_raw(j, "?", 1);
                i++;
            } else {
                json_raw(j, (const char *)(p + i), (int)k);
                i += k;
            }
        }
    }
    json_raw(j, "\"", 1);
}

static void json_uint(Json *j, unsigned long v) {
    char num[24];
    int n = snprintf(num, sizeof num, "%lu", v);
    json_raw(j, num, n);
}

static void json_device(Json *j, const PhidInfo *d) {
    JRAW(j, "{\"path\":");
    json_str(j, d->path, strlen(d->path));
    JRAW(j, ",\"vendor_id\":");
    json_uint(j, d->vendor);
    JRAW(j, ",\"product_id\":");
    json_uint(j, d->product);
    JRAW(j, ",\"product\":");
    json_str(j, d->name, strlen(d->name));
    JRAW(j, ",\"manufacturer\":");
    json_str(j, d->maker, strlen(d->maker));
    JRAW(j, ",\"serial\":");
    json_str(j, d->serial, strlen(d->serial));
    JRAW(j, ",\"report_len\":");
    json_uint(j, (unsigned long)d->report_len);
    JRAW(j, "}");
}

/* --- sysfs helpers ----------------------------------------------------- */

/* Reads a small sysfs file (text or binary) into buf and NUL-terminates it. Returns bytes read, or -1. */
static long read_file(const char *path, unsigned char *buf, size_t cap) {
    FILE *f = fopen(path, "rb");
    if (!f) return -1;
    size_t n = fread(buf, 1, cap - 1, f);
    int bad = ferror(f);
    fclose(f);
    if (bad) return -1;
    buf[n] = 0;
    return (long)n;
}

/* Copies n bytes of src into dst, dropping trailing newlines. */
static void copy_text(char *dst, size_t cap, const char *src, size_t n) {
    while (n && (src[n - 1] == '\n' || src[n - 1] == '\r')) n--;
    if (n > cap - 1) n = cap - 1;
    memcpy(dst, src, n);
    dst[n] = 0;
}

/* Reads HID_ID, HID_NAME and HID_UNIQ from a device's uevent text. Returns 1 when HID_ID parsed. */
static int parse_uevent(const char *text, PhidInfo *info) {
    int have_id = 0;
    const char *p = text;
    while (*p) {
        const char *eol = strchr(p, '\n');
        size_t len = eol ? (size_t)(eol - p) : strlen(p);
        if (len >= 7 && strncmp(p, "HID_ID=", 7) == 0) {
            /* HID_ID=bus:vendor:product, e.g. 0003:0000FEED:00001212 */
            unsigned bus = 0, ven = 0, prod = 0;
            if (sscanf(p + 7, "%x:%x:%x", &bus, &ven, &prod) == 3) {
                info->vendor = ven;
                info->product = prod;
                have_id = 1;
            }
        } else if (len >= 9 && strncmp(p, "HID_NAME=", 9) == 0) {
            copy_text(info->name, sizeof info->name, p + 9, len - 9);
        } else if (len >= 9 && strncmp(p, "HID_UNIQ=", 9) == 0) {
            copy_text(info->serial, sizeof info->serial, p + 9, len - 9);
        }
        p = eol ? eol + 1 : p + len;
    }
    return have_id;
}

/* Manufacturer lives on the USB device, a few levels above the HID device. Empty when not found. */
static void find_manufacturer(const char *dev_dir, char *out, size_t cap) {
    char dir[PATH_MAX];
    unsigned char buf[256];
    out[0] = 0;
    if (!realpath(dev_dir, dir)) return;
    for (int level = 0; level < 4 && strncmp(dir, "/sys/devices/", 13) == 0; level++) {
        char file[PATH_MAX + 32];
        snprintf(file, sizeof file, "%s/manufacturer", dir);
        long n = read_file(file, buf, sizeof buf);
        if (n >= 0) {
            copy_text(out, cap, (const char *)buf, (size_t)n);
            return;
        }
        char *slash = strrchr(dir, '/');
        if (!slash) return;
        *slash = 0;
    }
}

/* --- report descriptor ------------------------------------------------- */

typedef struct { uint32_t page, report_id, size, count; } HidGlobals;

/*
 * Walks a HID report descriptor. Returns 1 when a top-level Application collection
 * has usage page 0xFF50 and usage 0x4C56, and stores the length of a report ID 0x50
 * input report (ID byte included) in *report_len.
 */
static int plover_descriptor(const unsigned char *d, size_t n, int *report_len) {
    HidGlobals g = { 0, 0, 0, 0 }, stack[8];
    uint32_t bits[256];
    uint32_t usage = 0;
    int sp = 0, depth = 0, matched = 0, have_usage = 0;
    size_t i = 0;
    memset(bits, 0, sizeof bits);
    while (i < n) {
        unsigned prefix = d[i];
        if (prefix == 0xFE) { /* long item: 0xFE, data size, long tag, data */
            if (i + 2 >= n) break;
            i += 3 + d[i + 1];
            continue;
        }
        unsigned size = prefix & 0x03;
        if (size == 3) size = 4;
        unsigned type = (prefix >> 2) & 0x03;
        unsigned tag = (prefix >> 4) & 0x0F;
        if (i + 1 + size > n) break;
        uint32_t val = 0;
        for (unsigned k = 0; k < size; k++) val |= (uint32_t)d[i + 1 + k] << (8 * k);
        i += 1 + size;

        if (type == 0) { /* main */
            if (tag == 0x8) { /* Input: count its bits toward the report */
                bits[g.report_id & 0xFF] += g.size * g.count;
            } else if (tag == 0xA) { /* Collection */
                if (depth == 0 && val == 1 && have_usage && usage == ((PHID_USAGE_PAGE << 16) | PHID_USAGE))
                    matched = 1;
                depth++;
            } else if (tag == 0xC) { /* End Collection */
                if (depth > 0) depth--;
            }
            have_usage = 0; /* local items apply to one main item only */
        } else if (type == 1) { /* global */
            switch (tag) {
            case 0x0: g.page = val; break;
            case 0x7: g.size = val; break;
            case 0x8: g.report_id = val; break;
            case 0x9: g.count = val; break;
            case 0xA: if (sp < 8) stack[sp++] = g; break;
            case 0xB: if (sp > 0) g = stack[--sp]; break;
            default: break;
            }
        } else if (type == 2 && tag == 0x0 && !have_usage) { /* local Usage (first one counts) */
            usage = (size == 4) ? val : ((g.page << 16) | (val & 0xFFFF));
            have_usage = 1;
        }
    }
    if (!matched) return 0;
    *report_len = bits[PHID_REPORT_ID] ? (int)((bits[PHID_REPORT_ID] + 7) / 8) + 1 : PHID_REPORT_LEN_DEFAULT;
    return 1;
}

/* Fills info for /sys/class/hidraw/<name> when it is a Plover HID device. */
static int probe(const char *name, PhidInfo *info) {
    char base[PATH_MAX], file[PATH_MAX + 64];
    unsigned char desc[8192];
    unsigned char ue[4096];
    snprintf(base, sizeof base, "%s/%s/device", PHID_SYS_HIDRAW, name);
    snprintf(file, sizeof file, "%s/report_descriptor", base);
    long n = read_file(file, desc, sizeof desc);
    if (n <= 0) return 0;
    int report_len = 0;
    if (!plover_descriptor(desc, (size_t)n, &report_len)) return 0;

    memset(info, 0, sizeof *info);
    snprintf(info->path, sizeof info->path, "/dev/%s", name);
    snprintf(file, sizeof file, "%s/uevent", base);
    if (read_file(file, ue, sizeof ue) >= 0) parse_uevent((const char *)ue, info);
    find_manufacturer(base, info->maker, sizeof info->maker);
    info->report_len = report_len;
    return 1;
}

/* --- ABI: enumeration -------------------------------------------------- */

PHID_API int phid_scan(char *out, int cap) {
    Json j = { out, cap, 0 };
    int count = 0;
    JRAW(&j, "[");
    DIR *dir = opendir(PHID_SYS_HIDRAW);
    if (dir) {
        struct dirent *de;
        while ((de = readdir(dir)) != NULL) {
            if (strncmp(de->d_name, "hidraw", 6) != 0) continue;
            PhidInfo info;
            if (!probe(de->d_name, &info)) continue;
            if (count) JRAW(&j, ",");
            json_device(&j, &info);
            count++;
        }
        closedir(dir);
    }
    JRAW(&j, "]");
    if (!out || j.len >= cap) return -(j.len + 1);
    out[j.len] = 0;
    return count;
}

/* --- ABI: reading ------------------------------------------------------ */

PHID_API void *phid_open(const char *path) {
    PhidInfo info;
    if (!path || strncmp(path, "/dev/hidraw", 11) != 0 || strchr(path + 5, '/')) {
        g_last_error = EINVAL;
        return NULL;
    }
    /* Only Plover HID nodes are opened, whatever path the caller passes. */
    if (!probe(path + 5, &info)) {
        g_last_error = ENODEV;
        return NULL;
    }
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        g_last_error = errno;
        return NULL;
    }
    PhidHandle *h = (PhidHandle *)calloc(1, sizeof *h);
    if (!h) {
        g_last_error = ENOMEM;
        close(fd);
        return NULL;
    }
    h->fd = fd;
    return h;
}

PHID_API int phid_read(void *handle, unsigned char *out, int cap, int timeout_ms) {
    PhidHandle *h = (PhidHandle *)handle;
    if (!h || !out || cap <= 0) {
        g_last_error = EINVAL;
        return -1;
    }
    struct pollfd pfd;
    pfd.fd = h->fd;
    pfd.events = POLLIN;
    pfd.revents = 0;
    int pr = poll(&pfd, 1, timeout_ms < 0 ? -1 : timeout_ms);
    if (pr < 0) {
        if (errno == EINTR) return 0;
        g_last_error = errno;
        return -1;
    }
    if (pr == 0) return 0;
    if (pfd.revents & POLLIN) { /* a queued report is still delivered before a hang-up is seen */
        ssize_t n = read(h->fd, out, (size_t)cap);
        if (n > 0) return (int)n;
        if (n == 0 || errno == EAGAIN || errno == EINTR) return 0;
        g_last_error = errno;
        return -1;
    }
    if (pfd.revents & (POLLHUP | POLLERR | POLLNVAL)) {
        g_last_error = ENODEV;
        return -1;
    }
    return 0;
}

PHID_API void phid_close(void *handle) {
    PhidHandle *h = (PhidHandle *)handle;
    if (!h) return;
    if (h->fd >= 0) close(h->fd);
    free(h);
}

PHID_API int phid_last_error(void) { return g_last_error; }

#ifndef PLOVER_HID_DLL
/* --- CLI for checking real hardware ------------------------------------ */

static char *scan_json(int *count) {
    int need = -phid_scan(NULL, 0);
    char *json = (char *)malloc((size_t)need + 1);
    if (!json) return NULL;
    *count = phid_scan(json, need + 1);
    return json;
}

/* Pulls each "path" value out of the scan JSON (paths hold no quotes or backslashes). */
static int scan_paths(const char *json, char paths[][1024], int max) {
    int n = 0;
    const char *p = json;
    while (n < max && (p = strstr(p, "\"path\":\"")) != NULL) {
        p += 8;
        int k = 0;
        while (*p && *p != '"' && k < 1023) {
            if (*p == '\\' && p[1]) p++;
            paths[n][k++] = *p++;
        }
        paths[n][k] = 0;
        n++;
    }
    return n;
}

static double now_s(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

int main(int argc, char **argv) {
    const char *cmd = argc > 1 ? argv[1] : "list";
    int count = 0;
    char *json = scan_json(&count);
    if (!json) return 1;
    if (strcmp(cmd, "list") == 0) {
        printf("%s\n", json);
        free(json);
        return count > 0 ? 0 : 2;
    }
    if (strcmp(cmd, "watch") != 0) {
        fprintf(stderr, "usage: plover_hid list | watch [seconds]\n");
        free(json);
        return 1;
    }
    static char paths[8][1024];
    int n = scan_paths(json, paths, 8);
    free(json);
    void *handles[8] = { 0 };
    for (int i = 0; i < n; i++) {
        handles[i] = phid_open(paths[i]);
        printf("open %d: %s (error %d)\n", i, handles[i] ? "ok" : "failed", handles[i] ? 0 : phid_last_error());
    }
    double seconds = argc > 2 ? atof(argv[2]) : 10.0;
    double end = now_s() + seconds;
    while (now_s() < end) {
        for (int i = 0; i < n; i++) {
            if (!handles[i]) continue;
            unsigned char buf[256];
            int got = phid_read(handles[i], buf, sizeof buf, 20);
            if (got < 0) {
                printf("device %d gone (error %d)\n", i, phid_last_error());
                phid_close(handles[i]);
                handles[i] = NULL;
                continue;
            }
            if (!got) continue;
            printf("device %d:", i);
            for (int b = 0; b < got; b++) printf(" %02X", buf[b]);
            printf("\n");
            fflush(stdout);
        }
    }
    for (int i = 0; i < n; i++) phid_close(handles[i]);
    return 0;
}
#endif
