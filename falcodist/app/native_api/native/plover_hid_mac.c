/**
 * Native Plover HID reader (plover_hid), macOS backend
 * -------------------------------------
 * Reads Plover HID steno keyboards through IOKit's IOHIDManager: no browser
 * permission, no device picker, no Python HID package. Finds devices whose
 * PrimaryUsagePage / PrimaryUsage are 0xFF50 / 0x4C56 ("LV", plover/machine/
 * plover_hid.py), opens them with no options (so the OS keyboard keeps working)
 * and returns their input reports (report ID 0x50 + 8 bytes). Chording stays in
 * the caller; this file only enumerates, opens and reads.
 *
 * No macOS SDK is needed to build this file. IOKit and CoreFoundation are loaded
 * with dlopen/dlsym at run time, and the few prototypes and constants used are
 * declared below (they match the public headers). Nothing is linked against
 * the frameworks.
 *
 * C ABI (ctypes, see app/logic/plover_hid.py):
 *   int   phid_scan(char *out, int cap)        UTF-8 JSON array of matching devices;
 *                                              returns the count, or -(bytes needed) if cap is short
 *   void *phid_open(const char *path)          IORegistry entry ID (decimal) from phid_scan; NULL on failure
 *   int   phid_read(void *h, unsigned char *buf, int cap, int timeout_ms)
 *                                              bytes of one report (ID first), 0 on timeout,
 *                                              -1 when the device is gone or failed
 *   void  phid_close(void *h)
 *   int   phid_last_error(void)                IOReturn of the last IOKit failure (0xE0xxxxxx),
 *                                              or errno for a bad path or missing framework
 *
 * Reading model: IOKit delivers reports by callback on a run loop. The first
 * phid_read for a handle schedules the device on the calling thread's run loop and
 * registers the callback. Each later phid_read runs that loop until a report is
 * queued, the device is removed, or the timeout passes. All calls for one handle
 * must come from the same thread (the app uses one reader thread per device).
 *
 * Permissions: macOS 10.15+ can require Input Monitoring for the host app (Terminal,
 * Python, or FalcoType) when the OS treats the device as a keyboard. It asks once.
 * Not verified: there is no Mac here.
 *
 * Compilation & Tools Reference (macOS, cross-built from Windows without an SDK):
 *   Zig cross-compile (the builds used for the shipped files):
 *     zig cc -target aarch64-macos -shared -O2 -s -std=c11 -Wall -Wextra -DPLOVER_HID_DLL plover_hid_mac.c -o ..\plover_hid-darwin-arm64.dylib   (51376 bytes)
 *     zig cc -target x86_64-macos  -shared -O2 -s -std=c11 -Wall -Wextra -DPLOVER_HID_DLL plover_hid_mac.c -o ..\plover_hid-darwin-x64.dylib     (22016 bytes)
 *   CLI with the same zig (non-DLL build, for checking real hardware):
 *     zig cc -target aarch64-macos -O2 -s -std=c11 -Wall -Wextra plover_hid_mac.c -o plover_hid
 *     plover_hid list               print the matching devices as JSON
 *     plover_hid watch [seconds]    print every report from every device (default 10 s)
 *   Clang on a Mac (not run in the Windows build):
 *     clang -shared -O2 -std=c11 -Wall -Wextra -DPLOVER_HID_DLL plover_hid_mac.c -o plover_hid-darwin-<arch>.dylib
 */

#if !defined(__APPLE__)
#error "plover_hid_mac.c is the macOS IOKit backend; other platforms need their own"
#endif

#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef PLOVER_HID_DLL
#define PHID_API __attribute__((visibility("default")))
#else
#define PHID_API
#endif

#define PHID_USAGE_PAGE 0xFF50
#define PHID_USAGE 0x4C56
#define PHID_REPORT_LEN 9      /* 0x50 + 8 data bytes */
#define PHID_RING 256          /* queued reports per device */
#define PHID_REPORT_MAX 64     /* largest report kept */

/* --- minimal CoreFoundation / IOKit declarations (no SDK) ---------------- */

typedef const void *CFTypeRef;
typedef const void *CFAllocatorRef;
typedef const void *CFStringRef;
typedef const void *CFNumberRef;
typedef const void *CFDictionaryRef;
typedef void *CFMutableDictionaryRef;
typedef const void *CFSetRef;
typedef void *CFRunLoopRef;
typedef void *IOHIDManagerRef;
typedef void *IOHIDDeviceRef;
typedef unsigned long CFTypeID;
typedef long CFIndex;
typedef unsigned char Boolean;
typedef double CFTimeInterval;
typedef uint32_t CFStringEncoding;
typedef uint32_t IOOptionBits;
typedef int IOReturn;                    /* kern_return_t */
typedef unsigned int io_object_t;        /* mach_port_t based */
typedef io_object_t io_service_t;
typedef io_object_t io_registry_entry_t;

typedef void (*IOHIDReportCallback)(void *ctx, IOReturn result, void *sender, int type,
                                    uint32_t report_id, uint8_t *report, CFIndex length);
typedef void (*IOHIDCallback)(void *ctx, IOReturn result, void *sender);

#define kCFStringEncodingUTF8 ((CFStringEncoding)0x08000100u)
#define kCFNumberSInt32Type ((CFIndex)3)
#define kCFNumberSInt64Type ((CFIndex)4)
#define kCFRunLoopRunFinished 1
#define kIOReturnSuccess 0
#define kIOHIDOptionsTypeNone 0u
#define kIOHIDReportTypeInput 0
#define PHID_IO_MAIN_PORT 0u     /* MACH_PORT_NULL: the default master port */

typedef struct {
    /* CoreFoundation */
    CFStringRef (*CFStringCreateWithCString)(CFAllocatorRef, const char *, CFStringEncoding);
    Boolean (*CFStringGetCString)(CFStringRef, char *, CFIndex, CFStringEncoding);
    CFTypeID (*CFStringGetTypeID)(void);
    CFNumberRef (*CFNumberCreate)(CFAllocatorRef, CFIndex, const void *);
    Boolean (*CFNumberGetValue)(CFNumberRef, CFIndex, void *);
    CFTypeID (*CFNumberGetTypeID)(void);
    CFMutableDictionaryRef (*CFDictionaryCreateMutable)(CFAllocatorRef, CFIndex, const void *, const void *);
    void (*CFDictionarySetValue)(CFMutableDictionaryRef, const void *, const void *);
    CFIndex (*CFSetGetCount)(CFSetRef);
    void (*CFSetGetValues)(CFSetRef, const void **);
    void (*CFRelease)(CFTypeRef);
    CFTypeID (*CFGetTypeID)(CFTypeRef);
    CFRunLoopRef (*CFRunLoopGetCurrent)(void);
    int32_t (*CFRunLoopRunInMode)(CFStringRef, CFTimeInterval, Boolean);
    /* IOKit: IOHIDManager and IOHIDDevice */
    IOHIDManagerRef (*IOHIDManagerCreate)(CFAllocatorRef, IOOptionBits);
    void (*IOHIDManagerSetDeviceMatching)(IOHIDManagerRef, CFDictionaryRef);
    IOReturn (*IOHIDManagerOpen)(IOHIDManagerRef, IOOptionBits);
    IOReturn (*IOHIDManagerClose)(IOHIDManagerRef, IOOptionBits);
    CFSetRef (*IOHIDManagerCopyDevices)(IOHIDManagerRef);
    IOHIDDeviceRef (*IOHIDDeviceCreate)(CFAllocatorRef, io_service_t);
    io_service_t (*IOHIDDeviceGetService)(IOHIDDeviceRef);
    CFTypeRef (*IOHIDDeviceGetProperty)(IOHIDDeviceRef, CFStringRef);
    IOReturn (*IOHIDDeviceOpen)(IOHIDDeviceRef, IOOptionBits);
    IOReturn (*IOHIDDeviceClose)(IOHIDDeviceRef, IOOptionBits);
    void (*IOHIDDeviceScheduleWithRunLoop)(IOHIDDeviceRef, CFRunLoopRef, CFStringRef);
    void (*IOHIDDeviceUnscheduleFromRunLoop)(IOHIDDeviceRef, CFRunLoopRef, CFStringRef);
    void (*IOHIDDeviceRegisterInputReportCallback)(IOHIDDeviceRef, uint8_t *, CFIndex, IOHIDReportCallback, void *);
    void (*IOHIDDeviceRegisterRemovalCallback)(IOHIDDeviceRef, IOHIDCallback, void *);
    /* IOKit: registry */
    IOReturn (*IORegistryEntryGetRegistryEntryID)(io_registry_entry_t, uint64_t *);
    CFMutableDictionaryRef (*IORegistryEntryIDMatching)(uint64_t);
    io_service_t (*IOServiceGetMatchingService)(unsigned int, CFDictionaryRef);
    IOReturn (*IOObjectRelease)(io_object_t);
} PhidApi;

static PhidApi g_api;
static CFStringRef g_mode;          /* kCFRunLoopDefaultMode */
static CFAllocatorRef g_alloc;      /* kCFAllocatorDefault */
static const void *g_key_cb;        /* &kCFTypeDictionaryKeyCallBacks */
static const void *g_value_cb;      /* &kCFTypeDictionaryValueCallBacks */
static int g_api_ready;
static pthread_once_t g_api_once = PTHREAD_ONCE_INIT;

/* Per thread: each device has its own reader thread. */
static _Thread_local int g_last_error = 0;

/* Function pointers are copied from dlsym's void * (POSIX allows this). */
#define LOAD_FN(lib, name)                                  \
    do {                                                    \
        void *p_ = dlsym((lib), #name);                     \
        if (!p_) ok = 0;                                    \
        memcpy(&g_api.name, &p_, sizeof p_);                \
    } while (0)

static void load_api(void) {
    void *cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", RTLD_LAZY | RTLD_LOCAL);
    void *io = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_LAZY | RTLD_LOCAL);
    int ok = cf != NULL && io != NULL;
    if (!ok) return;

    LOAD_FN(cf, CFStringCreateWithCString);
    LOAD_FN(cf, CFStringGetCString);
    LOAD_FN(cf, CFStringGetTypeID);
    LOAD_FN(cf, CFNumberCreate);
    LOAD_FN(cf, CFNumberGetValue);
    LOAD_FN(cf, CFNumberGetTypeID);
    LOAD_FN(cf, CFDictionaryCreateMutable);
    LOAD_FN(cf, CFDictionarySetValue);
    LOAD_FN(cf, CFSetGetCount);
    LOAD_FN(cf, CFSetGetValues);
    LOAD_FN(cf, CFRelease);
    LOAD_FN(cf, CFGetTypeID);
    LOAD_FN(cf, CFRunLoopGetCurrent);
    LOAD_FN(cf, CFRunLoopRunInMode);

    LOAD_FN(io, IOHIDManagerCreate);
    LOAD_FN(io, IOHIDManagerSetDeviceMatching);
    LOAD_FN(io, IOHIDManagerOpen);
    LOAD_FN(io, IOHIDManagerClose);
    LOAD_FN(io, IOHIDManagerCopyDevices);
    LOAD_FN(io, IOHIDDeviceCreate);
    LOAD_FN(io, IOHIDDeviceGetService);
    LOAD_FN(io, IOHIDDeviceGetProperty);
    LOAD_FN(io, IOHIDDeviceOpen);
    LOAD_FN(io, IOHIDDeviceClose);
    LOAD_FN(io, IOHIDDeviceScheduleWithRunLoop);
    LOAD_FN(io, IOHIDDeviceUnscheduleFromRunLoop);
    LOAD_FN(io, IOHIDDeviceRegisterInputReportCallback);
    LOAD_FN(io, IOHIDDeviceRegisterRemovalCallback);
    LOAD_FN(io, IORegistryEntryGetRegistryEntryID);
    LOAD_FN(io, IORegistryEntryIDMatching);
    LOAD_FN(io, IOServiceGetMatchingService);
    LOAD_FN(io, IOObjectRelease);

    /* Data symbols: kCFRunLoopDefaultMode and kCFAllocatorDefault hold pointers. */
    void *p = dlsym(cf, "kCFRunLoopDefaultMode");
    if (p) memcpy(&g_mode, p, sizeof g_mode); else ok = 0;
    p = dlsym(cf, "kCFAllocatorDefault");
    if (p) memcpy(&g_alloc, p, sizeof g_alloc); else ok = 0;
    /* The CFType callback tables are structs: their addresses are what CFDictionary needs. */
    g_key_cb = dlsym(cf, "kCFTypeDictionaryKeyCallBacks");
    g_value_cb = dlsym(cf, "kCFTypeDictionaryValueCallBacks");
    if (!g_key_cb || !g_value_cb) ok = 0;

    g_api_ready = ok;
}

static int api_ready(void) {
    pthread_once(&g_api_once, load_api);
    return g_api_ready;
}

/* --- handle ------------------------------------------------------------ */

typedef struct {
    unsigned char data[PHID_REPORT_MAX];
    int len;
} PhidReport;

typedef struct {
    IOHIDDeviceRef dev;
    io_service_t service;      /* kept until close: the device object may reference it */
    CFRunLoopRef loop;         /* run loop the device was scheduled on */
    int scheduled;
    int gone;                  /* set by the removal callback */
    int head, count, dropped;
    PhidReport ring[PHID_RING];
    uint8_t scratch[PHID_REPORT_MAX];  /* IOKit writes each report here */
} PhidHandle;

static double now_s(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

/* --- small JSON writer ------------------------------------------------- */

typedef struct { char *out; int cap; int len; } Json;

#define JRAW(j, lit) json_raw((j), (lit), (int)sizeof(lit) - 1)

static void json_raw(Json *j, const char *s, int n) {
    if (j->out && j->len + n < j->cap) memcpy(j->out + j->len, s, (size_t)n);
    j->len += n;
}

static void json_str(Json *j, const char *s) {
    char esc[8];
    JRAW(j, "\"");
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') {
            esc[0] = '\\';
            esc[1] = (char)c;
            json_raw(j, esc, 2);
        } else if (c < 0x20) {
            snprintf(esc, sizeof esc, "\\u%04x", c);
            json_raw(j, esc, 6);
        } else {
            json_raw(j, (const char *)&c, 1); /* CFString UTF-8 passes through */
        }
    }
    JRAW(j, "\"");
}

static void json_int(Json *j, long v) {
    char num[24];
    int n = snprintf(num, sizeof num, "%ld", v);
    json_raw(j, num, n);
}

typedef struct {
    char path[32];             /* IORegistry entry ID, decimal */
    long vendor, product;
    char name[256], maker[256], serial[256];
    int report_len;
} PhidInfo;

static void json_device(Json *j, const PhidInfo *d) {
    JRAW(j, "{\"path\":");
    json_str(j, d->path);
    JRAW(j, ",\"vendor_id\":");
    json_int(j, d->vendor);
    JRAW(j, ",\"product_id\":");
    json_int(j, d->product);
    JRAW(j, ",\"product\":");
    json_str(j, d->name);
    JRAW(j, ",\"manufacturer\":");
    json_str(j, d->maker);
    JRAW(j, ",\"serial\":");
    json_str(j, d->serial);
    JRAW(j, ",\"report_len\":");
    json_int(j, d->report_len);
    JRAW(j, "}");
}

/* --- IOKit helpers ----------------------------------------------------- */

static CFStringRef cf_key(const char *s) {
    return g_api.CFStringCreateWithCString(g_alloc, s, kCFStringEncodingUTF8);
}

static int prop_number(IOHIDDeviceRef dev, const char *key, long *out) {
    CFStringRef k = cf_key(key);
    if (!k) return 0;
    CFTypeRef v = g_api.IOHIDDeviceGetProperty(dev, k);
    g_api.CFRelease(k);
    if (!v || g_api.CFGetTypeID(v) != g_api.CFNumberGetTypeID()) return 0;
    int64_t x = 0;
    if (!g_api.CFNumberGetValue((CFNumberRef)v, kCFNumberSInt64Type, &x)) return 0;
    *out = (long)x;
    return 1;
}

static int prop_string(IOHIDDeviceRef dev, const char *key, char *out, size_t cap) {
    out[0] = 0;
    CFStringRef k = cf_key(key);
    if (!k) return 0;
    CFTypeRef v = g_api.IOHIDDeviceGetProperty(dev, k);
    g_api.CFRelease(k);
    if (!v || g_api.CFGetTypeID(v) != g_api.CFStringGetTypeID()) return 0;
    return g_api.CFStringGetCString((CFStringRef)v, out, (CFIndex)cap, kCFStringEncodingUTF8) ? 1 : 0;
}

static int is_plover(IOHIDDeviceRef dev) {
    long page = 0, usage = 0;
    return prop_number(dev, "PrimaryUsagePage", &page) && prop_number(dev, "PrimaryUsage", &usage) &&
           page == PHID_USAGE_PAGE && usage == PHID_USAGE;
}

static void set_number(CFMutableDictionaryRef dict, const char *key, int32_t value) {
    CFStringRef k = cf_key(key);
    CFNumberRef v = g_api.CFNumberCreate(g_alloc, kCFNumberSInt32Type, &value);
    if (k && v) g_api.CFDictionarySetValue(dict, k, v);
    if (k) g_api.CFRelease(k);
    if (v) g_api.CFRelease(v);
}

/* Matching dictionary: PrimaryUsagePage 0xFF50 and PrimaryUsage 0x4C56. Caller releases it. */
static CFMutableDictionaryRef plover_matching(void) {
    CFMutableDictionaryRef dict = g_api.CFDictionaryCreateMutable(g_alloc, 0, g_key_cb, g_value_cb);
    if (!dict) return NULL;
    set_number(dict, "PrimaryUsagePage", PHID_USAGE_PAGE);
    set_number(dict, "PrimaryUsage", PHID_USAGE);
    return dict;
}

static void device_info(IOHIDDeviceRef dev, PhidInfo *info) {
    uint64_t id = 0;
    io_service_t svc = g_api.IOHIDDeviceGetService(dev);
    memset(info, 0, sizeof *info);
    if (svc) g_api.IORegistryEntryGetRegistryEntryID(svc, &id);
    snprintf(info->path, sizeof info->path, "%llu", (unsigned long long)id);
    prop_number(dev, "VendorID", &info->vendor);
    prop_number(dev, "ProductID", &info->product);
    prop_string(dev, "Product", info->name, sizeof info->name);
    prop_string(dev, "Manufacturer", info->maker, sizeof info->maker);
    prop_string(dev, "SerialNumber", info->serial, sizeof info->serial);
    info->report_len = PHID_REPORT_LEN;
}

/* --- ABI: enumeration -------------------------------------------------- */

PHID_API int phid_scan(char *out, int cap) {
    Json j = { out, cap, 0 };
    int count = 0;
    JRAW(&j, "[");
    if (api_ready()) {
        IOHIDManagerRef mgr = g_api.IOHIDManagerCreate(g_alloc, kIOHIDOptionsTypeNone);
        CFMutableDictionaryRef match = plover_matching();
        if (mgr) {
            if (match) g_api.IOHIDManagerSetDeviceMatching(mgr, match);
            g_api.IOHIDManagerOpen(mgr, kIOHIDOptionsTypeNone);
            CFSetRef set = g_api.IOHIDManagerCopyDevices(mgr);
            if (set) {
                CFIndex n = g_api.CFSetGetCount(set);
                const void **devs = n > 0 ? (const void **)malloc((size_t)n * sizeof *devs) : NULL;
                if (devs) {
                    g_api.CFSetGetValues(set, devs);
                    for (CFIndex i = 0; i < n; i++) {
                        IOHIDDeviceRef dev = (IOHIDDeviceRef)devs[i];
                        if (!is_plover(dev)) continue;
                        PhidInfo info;
                        device_info(dev, &info);
                        if (count) JRAW(&j, ",");
                        json_device(&j, &info);
                        count++;
                    }
                    free(devs);
                }
                g_api.CFRelease(set);
            }
            g_api.IOHIDManagerClose(mgr, kIOHIDOptionsTypeNone);
            g_api.CFRelease(mgr);
        }
        if (match) g_api.CFRelease(match);
    }
    JRAW(&j, "]");
    if (!out || j.len >= cap) return -(j.len + 1);
    out[j.len] = 0;
    return count;
}

/* --- reading: callbacks, queue and run loop ---------------------------- */

static void on_input_report(void *ctx, IOReturn result, void *sender, int type, uint32_t report_id,
                            uint8_t *report, CFIndex length) {
    PhidHandle *h = (PhidHandle *)ctx;
    (void)sender;
    if (result != kIOReturnSuccess || type != kIOHIDReportTypeInput || !report || length <= 0) return;
    if (h->count == PHID_RING) {
        h->dropped++;
        return;
    }
    PhidReport *slot = &h->ring[(h->head + h->count) % PHID_RING];
    if (report_id == 0 || (length >= PHID_REPORT_LEN && report[0] == (uint8_t)report_id)) {
        /* The buffer already starts with the report ID (or the device sends no IDs). */
        int n = length < PHID_REPORT_MAX ? (int)length : PHID_REPORT_MAX;
        memcpy(slot->data, report, (size_t)n);
        slot->len = n;
    } else {
        /* IOKit gave the ID separately, so put it back in front of the payload. */
        int payload = length < PHID_REPORT_MAX - 1 ? (int)length : PHID_REPORT_MAX - 1;
        slot->data[0] = (uint8_t)report_id;
        memcpy(slot->data + 1, report, (size_t)payload);
        slot->len = payload + 1;
    }
    h->count++;
}

static void on_removed(void *ctx, IOReturn result, void *sender) {
    (void)result;
    (void)sender;
    ((PhidHandle *)ctx)->gone = 1;
}

static int pop_report(PhidHandle *h, unsigned char *out, int cap) {
    PhidReport *r = &h->ring[h->head];
    int n = r->len < cap ? r->len : cap;
    memcpy(out, r->data, (size_t)n);
    h->head = (h->head + 1) % PHID_RING;
    h->count--;
    return n;
}

/* --- ABI: open, read, close -------------------------------------------- */

PHID_API void *phid_open(const char *path) {
    if (!api_ready()) {
        g_last_error = ENOSYS;
        return NULL;
    }
    if (!path) {
        g_last_error = EINVAL;
        return NULL;
    }
    char *end = NULL;
    errno = 0;
    unsigned long long id = strtoull(path, &end, 10);
    if (errno || end == path || *end) {
        g_last_error = EINVAL;
        return NULL;
    }
    CFMutableDictionaryRef match = g_api.IORegistryEntryIDMatching((uint64_t)id);
    if (!match) {
        g_last_error = ENOMEM;
        return NULL;
    }
    /* IOServiceGetMatchingService consumes the matching dictionary. */
    io_service_t svc = g_api.IOServiceGetMatchingService(PHID_IO_MAIN_PORT, match);
    if (!svc) {
        g_last_error = ENODEV;
        return NULL;
    }
    IOHIDDeviceRef dev = g_api.IOHIDDeviceCreate(g_alloc, svc);
    if (!dev) {
        g_api.IOObjectRelease(svc);
        g_last_error = ENODEV;
        return NULL;
    }
    if (!is_plover(dev)) {
        g_api.CFRelease(dev);
        g_api.IOObjectRelease(svc);
        g_last_error = ENODEV;
        return NULL;
    }
    IOReturn r = g_api.IOHIDDeviceOpen(dev, kIOHIDOptionsTypeNone);
    if (r != kIOReturnSuccess) {
        g_api.CFRelease(dev);
        g_api.IOObjectRelease(svc);
        g_last_error = r;
        return NULL;
    }
    PhidHandle *h = (PhidHandle *)calloc(1, sizeof *h);
    if (!h) {
        g_api.IOHIDDeviceClose(dev, kIOHIDOptionsTypeNone);
        g_api.CFRelease(dev);
        g_api.IOObjectRelease(svc);
        g_last_error = ENOMEM;
        return NULL;
    }
    h->dev = dev;
    h->service = svc;
    return h;
}

PHID_API int phid_read(void *handle, unsigned char *out, int cap, int timeout_ms) {
    PhidHandle *h = (PhidHandle *)handle;
    if (!h || !out || cap <= 0) {
        g_last_error = EINVAL;
        return -1;
    }
    if (!h->scheduled) {
        /* First read: tie the device to this thread's run loop and start receiving. */
        h->loop = g_api.CFRunLoopGetCurrent();
        g_api.IOHIDDeviceScheduleWithRunLoop(h->dev, h->loop, g_mode);
        g_api.IOHIDDeviceRegisterInputReportCallback(h->dev, h->scratch, PHID_REPORT_MAX, on_input_report, h);
        g_api.IOHIDDeviceRegisterRemovalCallback(h->dev, on_removed, h);
        h->scheduled = 1;
    }
    double deadline = timeout_ms < 0 ? -1.0 : now_s() + timeout_ms / 1000.0;
    for (;;) {
        double left = deadline < 0 ? 1.0 : deadline - now_s();
        if (left < 0) left = 0;
        int32_t rc = g_api.CFRunLoopRunInMode(g_mode, left, 1);
        if (h->count) return pop_report(h, out, cap);
        if (h->gone) {
            g_last_error = ENODEV;
            return -1;
        }
        if (deadline >= 0 && now_s() >= deadline) return 0;
        if (rc == kCFRunLoopRunFinished) { /* no sources: avoid a busy spin */
            struct timespec ts = { 0, 1000000 };
            nanosleep(&ts, NULL);
        }
    }
}

PHID_API void phid_close(void *handle) {
    PhidHandle *h = (PhidHandle *)handle;
    if (!h) return;
    if (h->scheduled) g_api.IOHIDDeviceUnscheduleFromRunLoop(h->dev, h->loop, g_mode);
    g_api.IOHIDDeviceClose(h->dev, kIOHIDOptionsTypeNone);
    g_api.CFRelease(h->dev);
    g_api.IOObjectRelease(h->service);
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

/* Pulls each "path" value out of the scan JSON (IDs are plain digits). */
static int scan_paths(const char *json, char paths[][1024], int max) {
    int n = 0;
    const char *p = json;
    while (n < max && (p = strstr(p, "\"path\":\"")) != NULL) {
        p += 8;
        int k = 0;
        while (*p && *p != '"' && k < 1023) paths[n][k++] = *p++;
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
