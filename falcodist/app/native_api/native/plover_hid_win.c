/**
 * Native Plover HID reader (plover_hid), Windows backend
 * -------------------------------------
 * Reads Plover HID steno keyboards straight from the OS HID stack: no browser
 * permission, no device picker, no Python HID package. Finds every collection
 * with usage page 0xFF50 / usage 0x4C56 ("LV", plover/machine/plover_hid.py),
 * opens it shared and returns its raw input reports (report ID 0x50 + 8 bytes).
 * Chording stays in the caller; this file only enumerates, opens and reads.
 *
 * C ABI (ctypes, see app/logic/plover_hid.py):
 *   int   phid_scan(char *out, int cap)        UTF-8 JSON array of matching devices;
 *                                              returns the count, or -(bytes needed) if cap is short
 *   void *phid_open(const char *path)          UTF-8 device path from phid_scan; NULL on failure
 *   int   phid_read(void *h, unsigned char *buf, int cap, int timeout_ms)
 *                                              bytes of one report (ID first), 0 on timeout,
 *                                              -1 when the device is gone or failed
 *   void  phid_close(void *h)
 *   int   phid_last_error(void)                GetLastError() of the last failure
 *
 * Compilation & Tools Reference (Windows x64):
 *   MSVC (Recommended):
 *     cl.exe /O2 /LD /utf-8 /std:c11 -DPLOVER_HID_DLL plover_hid_win.c /Fe:..\plover_hid-win-x64.dll hid.lib setupapi.lib /link /OPT:REF /OPT:ICF
 *   MinGW GCC Fallback (C:\msys64\ucrt64\bin):
 *     gcc -shared -O2 -s -std=c11 -DPLOVER_HID_DLL plover_hid_win.c -o ..\plover_hid-win-x64.dll -lhid -lsetupapi -static-libgcc
 *   CLI (non-DLL build, for checking real hardware):
 *     gcc -O2 -s -std=c11 plover_hid_win.c -o plover_hid.exe -lhid -lsetupapi -static-libgcc
 *     plover_hid list               print the matching devices as JSON
 *     plover_hid watch [seconds]    print every report from every device (default 10 s)
 */

#ifndef _WIN32
#error "plover_hid_win.c is the Windows HID backend; other platforms need their own"
#endif

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <setupapi.h>
#include <hidsdi.h>
#include <hidpi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef PLOVER_HID_DLL
#define PHID_API __declspec(dllexport)
#else
#define PHID_API
#endif

#define PHID_USAGE_PAGE 0xFF50
#define PHID_USAGE 0x4C56

/* Per thread: each device has its own reader thread. */
#if defined(_MSC_VER)
#define PHID_THREAD __declspec(thread)
#else
#define PHID_THREAD _Thread_local
#endif
static PHID_THREAD DWORD g_last_error = 0;

typedef struct {
    HANDLE file;
    HANDLE event;
    OVERLAPPED ov;
    BOOL pending;
    DWORD report_len;
    unsigned char buf[256];
} PhidHandle;

/* --- small JSON writer ------------------------------------------------- */

typedef struct { char *out; int cap; int len; } Json;

static void json_raw(Json *j, const char *s, int n) {
    if (j->out && j->len + n < j->cap) memcpy(j->out + j->len, s, (size_t)n);
    j->len += n;
}

static void json_str(Json *j, const char *s) {
    json_raw(j, "\"", 1);
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        char esc[8];
        if (c == '"' || c == '\\') { esc[0] = '\\'; esc[1] = (char)c; json_raw(j, esc, 2); }
        else if (c < 0x20) { snprintf(esc, sizeof esc, "\\u%04x", c); json_raw(j, esc, 6); }
        else json_raw(j, (const char *)&c, 1);
    }
    json_raw(j, "\"", 1);
}

static void json_wide(Json *j, const WCHAR *w) {
    char utf8[512];
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, utf8, (int)sizeof utf8, NULL, NULL);
    if (n <= 0) utf8[0] = 0;
    json_str(j, utf8);
}

static void json_int(Json *j, long v) {
    char num[24];
    int n = snprintf(num, sizeof num, "%ld", v);
    json_raw(j, num, n);
}

/* --- enumeration cache ------------------------------------------------- */
/*
 * SetupDi enumerates every HID interface on the system on each scan. Querying
 * HidD_GetProductString / Manufacturer / Serial issues USB control transfers
 * directly to the device, so repeating that every second on an already-open
 * keyboard generates unnecessary USB bus traffic. Cache each DevicePath's
 * classification and strings while it stays present in SetupDi; evict any
 * entry that disappears so a replugged device is always queried fresh.
 */
#define PHID_CACHE_CAP 128

typedef struct {
    WCHAR path[512];
    BOOL present;
    BOOL is_plover;
    USHORT vendor_id;
    USHORT product_id;
    USHORT report_len;
    WCHAR product[256];
    WCHAR maker[256];
    WCHAR serial[256];
} PhidCacheEntry;

static SRWLOCK g_cache_lock = SRWLOCK_INIT;
static PhidCacheEntry g_cache[PHID_CACHE_CAP];
static int g_cache_len = 0;

static PhidCacheEntry *cache_find(const WCHAR *path) {
    for (int i = 0; i < g_cache_len; i++) {
        if (_wcsicmp(g_cache[i].path, path) == 0) return &g_cache[i];
    }
    return NULL;
}

static void cache_begin_scan(void) {
    for (int i = 0; i < g_cache_len; i++) g_cache[i].present = FALSE;
}

static void cache_end_scan(void) {
    int out = 0;
    for (int i = 0; i < g_cache_len; i++) {
        if (g_cache[i].present) {
            if (out != i) g_cache[out] = g_cache[i];
            out++;
        }
    }
    g_cache_len = out;
}

static void cache_store(const WCHAR *path, BOOL is_plover, USHORT vid, USHORT pid,
                        USHORT report_len, const WCHAR *product, const WCHAR *maker, const WCHAR *serial) {
    if (g_cache_len >= PHID_CACHE_CAP) return;
    if (wcslen(path) >= (sizeof g_cache[0].path / sizeof(WCHAR))) return;
    PhidCacheEntry *e = &g_cache[g_cache_len++];
    memset(e, 0, sizeof *e);
    wcscpy_s(e->path, sizeof e->path / sizeof(WCHAR), path);
    e->present = TRUE;
    e->is_plover = is_plover;
    e->vendor_id = vid;
    e->product_id = pid;
    e->report_len = report_len;
    if (product) wcsncpy_s(e->product, sizeof e->product / sizeof(WCHAR), product, _TRUNCATE);
    if (maker) wcsncpy_s(e->maker, sizeof e->maker / sizeof(WCHAR), maker, _TRUNCATE);
    if (serial) wcsncpy_s(e->serial, sizeof e->serial / sizeof(WCHAR), serial, _TRUNCATE);
}

static void json_device(Json *j, int *count, const WCHAR *path, USHORT vid, USHORT pid,
                        const WCHAR *product, const WCHAR *maker, const WCHAR *serial, USHORT report_len) {
    if (*count) json_raw(j, ",", 1);
    json_raw(j, "{\"path\":", 8); json_wide(j, path);
    json_raw(j, ",\"vendor_id\":", 13); json_int(j, vid);
    json_raw(j, ",\"product_id\":", 14); json_int(j, pid);
    json_raw(j, ",\"product\":", 11); json_wide(j, product);
    json_raw(j, ",\"manufacturer\":", 16); json_wide(j, maker);
    json_raw(j, ",\"serial\":", 10); json_wide(j, serial);
    json_raw(j, ",\"report_len\":", 14); json_int(j, report_len);
    json_raw(j, "}", 1);
    (*count)++;
}

/* --- enumeration ------------------------------------------------------- */

/* Opens a device for queries only (no read access is needed for attributes and caps). */
static HANDLE open_query(const WCHAR *path) {
    return CreateFileW(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
}

static BOOL plover_caps(HANDLE h, HIDP_CAPS *caps) {
    PHIDP_PREPARSED_DATA pre = NULL;
    BOOL ok = HidD_GetPreparsedData(h, &pre) && HidP_GetCaps(pre, caps) == HIDP_STATUS_SUCCESS;
    if (pre) HidD_FreePreparsedData(pre);
    return ok && caps->UsagePage == PHID_USAGE_PAGE && caps->Usage == PHID_USAGE;
}

PHID_API int phid_scan(char *out, int cap) {
    Json j = { out, cap, 0 };
    GUID guid;
    HidD_GetHidGuid(&guid);
    HDEVINFO set = SetupDiGetClassDevsW(&guid, NULL, NULL, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    int count = 0;
    json_raw(&j, "[", 1);
    AcquireSRWLockExclusive(&g_cache_lock);
    if (set != INVALID_HANDLE_VALUE) {
        cache_begin_scan();
        SP_DEVICE_INTERFACE_DATA iface;
        iface.cbSize = sizeof iface;
        for (DWORD i = 0; SetupDiEnumDeviceInterfaces(set, NULL, &guid, i, &iface); i++) {
            DWORD size = 0;
            SetupDiGetDeviceInterfaceDetailW(set, &iface, NULL, 0, &size, NULL);
            if (!size) continue;
            SP_DEVICE_INTERFACE_DETAIL_DATA_W *detail = (SP_DEVICE_INTERFACE_DETAIL_DATA_W *)malloc(size);
            if (!detail) continue;
            detail->cbSize = sizeof *detail;
            if (SetupDiGetDeviceInterfaceDetailW(set, &iface, detail, size, NULL, NULL)) {
                PhidCacheEntry *cached = cache_find(detail->DevicePath);
                if (cached) {
                    cached->present = TRUE;
                    if (cached->is_plover) {
                        json_device(&j, &count, cached->path, cached->vendor_id, cached->product_id,
                                    cached->product, cached->maker, cached->serial, cached->report_len);
                    }
                } else {
                    HANDLE h = open_query(detail->DevicePath);
                    HIDP_CAPS caps;
                    if (h != INVALID_HANDLE_VALUE) {
                        if (plover_caps(h, &caps)) {
                            HIDD_ATTRIBUTES attr;
                            WCHAR product[256] = L"", maker[256] = L"", serial[256] = L"";
                            attr.Size = sizeof attr;
                            if (!HidD_GetAttributes(h, &attr)) { attr.VendorID = 0; attr.ProductID = 0; }
                            HidD_GetProductString(h, product, sizeof product);
                            HidD_GetManufacturerString(h, maker, sizeof maker);
                            HidD_GetSerialNumberString(h, serial, sizeof serial);
                            cache_store(detail->DevicePath, TRUE, attr.VendorID, attr.ProductID,
                                        caps.InputReportByteLength, product, maker, serial);
                            json_device(&j, &count, detail->DevicePath, attr.VendorID, attr.ProductID,
                                        product, maker, serial, caps.InputReportByteLength);
                        } else {
                            cache_store(detail->DevicePath, FALSE, 0, 0, 0, NULL, NULL, NULL);
                        }
                        CloseHandle(h);
                    }
                }
            }
            free(detail);
        }
        cache_end_scan();
        SetupDiDestroyDeviceInfoList(set);
    }
    ReleaseSRWLockExclusive(&g_cache_lock);
    json_raw(&j, "]", 1);
    if (!out || j.len >= cap) return -(j.len + 1);
    out[j.len] = 0;
    return count;
}

/* --- reading ----------------------------------------------------------- */

PHID_API void *phid_open(const char *path_utf8) {
    WCHAR path[1024];
    if (!MultiByteToWideChar(CP_UTF8, 0, path_utf8, -1, path, 1024)) { g_last_error = GetLastError(); return NULL; }
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
                              OPEN_EXISTING, FILE_FLAG_OVERLAPPED, NULL);
    if (file == INVALID_HANDLE_VALUE) { g_last_error = GetLastError(); return NULL; }
    HIDP_CAPS caps;
    if (!plover_caps(file, &caps) || caps.InputReportByteLength == 0 || caps.InputReportByteLength > 256) {
        g_last_error = ERROR_BAD_DEVICE;
        CloseHandle(file);
        return NULL;
    }
    PhidHandle *h = (PhidHandle *)calloc(1, sizeof *h);
    if (!h) { CloseHandle(file); g_last_error = ERROR_OUTOFMEMORY; return NULL; }
    h->file = file;
    h->report_len = caps.InputReportByteLength;
    h->event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!h->event) { g_last_error = GetLastError(); CloseHandle(file); free(h); return NULL; }
    /* Keep a deeper queue so a busy reader thread never drops a key-up report. */
    HidD_SetNumInputBuffers(file, 64);
    return h;
}

/* One read stays pending across timeouts, so no report is lost to a cancel. */
PHID_API int phid_read(void *handle, unsigned char *out, int cap, int timeout_ms) {
    PhidHandle *h = (PhidHandle *)handle;
    if (!h) return -1;
    if (!h->pending) {
        memset(&h->ov, 0, sizeof h->ov);
        h->ov.hEvent = h->event;
        ResetEvent(h->event);
        if (!ReadFile(h->file, h->buf, h->report_len, NULL, &h->ov)) {
            DWORD err = GetLastError();
            if (err != ERROR_IO_PENDING) { g_last_error = err; return -1; }
        }
        h->pending = TRUE;
    }
    DWORD wait = WaitForSingleObject(h->event, timeout_ms < 0 ? INFINITE : (DWORD)timeout_ms);
    if (wait == WAIT_TIMEOUT) return 0;
    DWORD got = 0;
    h->pending = FALSE;
    if (wait != WAIT_OBJECT_0 || !GetOverlappedResult(h->file, &h->ov, &got, FALSE)) {
        g_last_error = GetLastError();
        return -1;
    }
    int n = (int)got < cap ? (int)got : cap;
    memcpy(out, h->buf, (size_t)n);
    return n;
}

PHID_API void phid_close(void *handle) {
    PhidHandle *h = (PhidHandle *)handle;
    if (!h) return;
    if (h->pending) {
        DWORD got;
        CancelIoEx(h->file, &h->ov);
        GetOverlappedResult(h->file, &h->ov, &got, TRUE);
    }
    CloseHandle(h->event);
    CloseHandle(h->file);
    free(h);
}

PHID_API int phid_last_error(void) { return (int)g_last_error; }

#ifdef PLOVER_HID_DLL
BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved) {
    (void)inst; (void)reason; (void)reserved;
    return TRUE;
}
#else
/* --- CLI for checking real hardware ------------------------------------ */

static char *scan_json(int *count) {
    int need = -phid_scan(NULL, 0);
    char *json = (char *)malloc((size_t)need + 1);
    if (!json) return NULL;
    *count = phid_scan(json, need + 1);
    return json;
}

/* Pulls each "path" value out of the scan JSON (paths hold no quotes; backslashes are escaped). */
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
    DWORD seconds = argc > 2 ? (DWORD)atoi(argv[2]) : 10;
    DWORD end = GetTickCount() + seconds * 1000;
    while (GetTickCount() < end) {
        for (int i = 0; i < n; i++) {
            if (!handles[i]) continue;
            unsigned char buf[256];
            int got = phid_read(handles[i], buf, sizeof buf, 20);
            if (got < 0) { printf("device %d gone (error %d)\n", i, phid_last_error()); phid_close(handles[i]); handles[i] = NULL; continue; }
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
