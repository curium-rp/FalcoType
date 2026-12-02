"""Tie managed Reader processes to FalcoType's lifetime (Windows Job Object)."""

import os

# Spawn flag: the child's first thread waits until resume(), so nothing it
# would create (WebView2, workers) can exist before it belongs to the job.
CREATE_SUSPENDED = 0x00000004


class KillOnCloseJob:
    """Children assigned here die when FalcoType's last job handle closes.

    That includes os._exit, crashes and taskkill, which skip the graceful
    lifespan shutdown. Failure to create or assign is non-fatal: the graceful
    stop path still applies, and the reason is kept for diagnostics.
    """

    def __init__(self):
        self.error = ""
        self._handle = None
        self._kernel32 = None
        self._ntdll = None
        if os.name != "nt":
            self.error = "Job objects are Windows-only."
            return
        try:
            self._create()
        except OSError as exc:
            self.error = f"Job object unavailable: {exc}"

    def _create(self):
        import ctypes
        from ctypes import wintypes

        class IoCounters(ctypes.Structure):
            _fields_ = [(name, ctypes.c_ulonglong) for name in (
                "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
                "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]

        class BasicLimits(ctypes.Structure):
            _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                        ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                        ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                        ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD),
                        ("SchedulingClass", wintypes.DWORD)]

        class ExtendedLimits(ctypes.Structure):
            _fields_ = [("BasicLimitInformation", BasicLimits), ("IoInfo", IoCounters),
                        ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                        ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateJobObjectW.argtypes = (wintypes.LPVOID, wintypes.LPCWSTR)
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.SetInformationJobObject.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
        kernel32.SetInformationJobObject.restype = wintypes.BOOL
        kernel32.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
        kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
        # Popen closes the primary thread handle, so resume the whole process.
        ntdll = ctypes.WinDLL("ntdll")
        ntdll.NtResumeProcess.argtypes = (wintypes.HANDLE,)
        ntdll.NtResumeProcess.restype = ctypes.c_long
        handle = kernel32.CreateJobObjectW(None, None)
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel32.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            error = ctypes.WinError(ctypes.get_last_error())
            ctypes.windll.kernel32.CloseHandle(handle)
            raise error
        self._handle = handle
        self._kernel32 = kernel32
        self._ntdll = ntdll

    @property
    def ready(self):
        """True when children can be spawned suspended and owned before they run."""
        return self._handle is not None

    def assign(self, process):
        """Return True when the child is now owned by the job."""
        handle = getattr(process, "_handle", None)
        if self._handle is None or not isinstance(handle, int):
            return False
        if not self._kernel32.AssignProcessToJobObject(self._handle, handle):
            import ctypes
            self.error = f"Could not assign the Reader to its job: {ctypes.WinError(ctypes.get_last_error())}"
            return False
        return True

    def resume(self, process):
        """Start a child spawned with CREATE_SUSPENDED; raise if it stays frozen."""
        status = self._ntdll.NtResumeProcess(int(process._handle))
        if status < 0:
            raise OSError(f"Could not resume the Reader process (NTSTATUS {status & 0xFFFFFFFF:#010x}).")
