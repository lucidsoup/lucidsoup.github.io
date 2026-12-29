// The platform layer. See compat.h for why it exists and what it promises.
//
// Two halves, one per family, and nothing clever in either: each function is
// the obvious call on that system, plus the one detail that is easy to miss.

#if !defined(_WIN32)
#define _GNU_SOURCE
#endif

#include "compat.h"
#include "host.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
// ============================================================== Windows

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#include <process.h>
#include <ole2.h>
#include <shellapi.h>

// UTF-8 to UTF-16 and back. Both return malloc'd strings, NULL on failure.
static wchar_t *wide(const char *s) {
   int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, NULL, 0);
   if (n <= 0) return NULL;
   wchar_t *w = xmalloc((size_t)n * sizeof *w);
   MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, w, n);
   return w;
}
static char *narrow(const wchar_t *w) {
   int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
   if (n <= 0) return NULL;
   char *s = xmalloc((size_t)n);
   WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL);
   return s;
}
static void slashes(char *s) {
   for (; *s; s++)
      if (*s == '\\') *s = '/';
}

void compat_args(int *argc, char ***argv) {
   int       n = 0;
   wchar_t **w = CommandLineToArgvW(GetCommandLineW(), &n);
   if (!w) return;
   char **out = xmalloc(((size_t)n + 1) * sizeof *out);
   for (int i = 0; i < n; i++) {
      out[i] = narrow(w[i]);
      if (!out[i]) out[i] = xstrdup("");
   }
   out[n] = NULL;
   LocalFree(w);
   *argc = n;
   *argv = out;
}

void compat_console(void) { SetConsoleOutputCP(CP_UTF8); }

static void (*quit_fn)(void) = NULL;
static BOOL WINAPI on_ctrl(DWORD kind) {
   (void)kind;
   // Windows runs this on a thread of its own, so it may do real work.
   if (quit_fn) quit_fn();
   fflush(stdout);
   ExitProcess(0);
   return TRUE;
}
void compat_on_quit(void (*fn)(void)) {
   quit_fn = fn;
   SetConsoleCtrlHandler(on_ctrl, TRUE);
}

bool net_init(void) {
   WSADATA wsa;
   return WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
}
sock_t net_listen_loopback(int port) {
   SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
   if (s == INVALID_SOCKET) return BAD_SOCK;
   // Not SO_REUSEADDR: on Windows that lets a second program bind the same port
   // and steal connections. SO_EXCLUSIVEADDRUSE is the opposite, and right here.
   BOOL one = TRUE;
   setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&one, sizeof one);
   struct sockaddr_in addr = {0};
   addr.sin_family = AF_INET;
   addr.sin_port = htons((u_short)port);
   addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
   if (bind(s, (struct sockaddr *)&addr, sizeof addr) == SOCKET_ERROR ||
       listen(s, 64) == SOCKET_ERROR) {
      int e = WSAGetLastError();
      closesocket(s);
      WSASetLastError(e);
      return BAD_SOCK;
   }
   return (sock_t)s;
}
sock_t net_connect_loopback(int port) {
   SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
   if (s == INVALID_SOCKET) return BAD_SOCK;
   struct sockaddr_in addr = {0};
   addr.sin_family = AF_INET;
   addr.sin_port = htons((u_short)port);
   addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
   if (connect(s, (struct sockaddr *)&addr, sizeof addr) == SOCKET_ERROR) {
      closesocket(s);
      return BAD_SOCK;
   }
   return (sock_t)s;
}
sock_t net_accept(sock_t srv) {
   for (;;) {
      SOCKET c = accept((SOCKET)srv, NULL, NULL);
      if (c != INVALID_SOCKET) {
         BOOL one = TRUE;
         setsockopt(c, IPPROTO_TCP, TCP_NODELAY, (const char *)&one, sizeof one);
         return (sock_t)c;
      }
      int e = WSAGetLastError();
      if (e == WSAEINTR || e == WSAECONNRESET || e == WSAEMFILE || e == WSAENOBUFS) {
         if (e == WSAEMFILE || e == WSAENOBUFS) Sleep(50);
         continue;
      }
      return BAD_SOCK;
   }
}
void sock_close(sock_t s) { closesocket((SOCKET)s); }
void sock_timeouts(sock_t s, int recv_ms, int send_ms) {
   DWORD r = (DWORD)recv_ms, w = (DWORD)send_ms;
   setsockopt((SOCKET)s, SOL_SOCKET, SO_RCVTIMEO, (const char *)&r, sizeof r);
   setsockopt((SOCKET)s, SOL_SOCKET, SO_SNDTIMEO, (const char *)&w, sizeof w);
}
long sock_recv(sock_t s, void *p, size_t n) {
   if (n > 0x40000000u) n = 0x40000000u;  // recv takes an int
   return recv((SOCKET)s, p, (int)n, 0);
}
long sock_send(sock_t s, const void *p, size_t n) {
   if (n > 0x40000000u) n = 0x40000000u;
   return send((SOCKET)s, p, (int)n, 0);
}
const char *net_error(void) {
   static char msg[256];
   snprintf(msg, sizeof msg, "winsock error %d", WSAGetLastError());
   return msg;
}

bool random_bytes(void *out, size_t n) {
   return BCryptGenRandom(NULL, out, (ULONG)n, BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0;
}

char *exe_path(const char *argv0) {
   wchar_t buf[32768];
   DWORD   n = GetModuleFileNameW(NULL, buf, sizeof buf / sizeof *buf);
   char   *s = NULL;
   if (n > 0 && n < sizeof buf / sizeof *buf) s = narrow(buf);
   if (!s) s = xstrdup(argv0);
   slashes(s);
   return s;
}

void open_browser(const char *url) {
   wchar_t *w = wide(url);
   if (!w) return;
   // ShellExecute answers a number above 32 for success, by long tradition.
   if ((INT_PTR)ShellExecuteW(NULL, L"open", w, NULL, NULL, SW_SHOWNORMAL) <= 32 && verbose)
      say("could not open a browser; do it by hand");
   free(w);
}

int ask_owner(const char *title, const char *text) {
   wchar_t *t = wide(title), *m = wide(text);
   int      r = -1;
   // "No" is the default button, so Enter pressed for something else says no.
   if (t && m) r = MessageBoxW(NULL, m, t, MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_TOPMOST | MB_SETFOREGROUND);
   free(t);
   free(m);
   return r == IDYES ? 1 : r == IDNO ? 0 : -1;
}

char *env_get(const char *name) {
   wchar_t *wn = wide(name);
   if (!wn) return NULL;
   wchar_t buf[32768];
   DWORD   n = GetEnvironmentVariableW(wn, buf, sizeof buf / sizeof *buf);
   free(wn);
   if (n == 0 || n >= sizeof buf / sizeof *buf) return NULL;
   return narrow(buf);
}
char path_list_sep(void) { return ';'; }

uint64_t now_ms(void) { return (uint64_t)GetTickCount64(); }
void     sleep_ms(unsigned ms) { Sleep(ms); }

void plugin_thread_init(void) {
   OleInitialize(NULL);
   MSG m;
   PeekMessageW(&m, NULL, 0, 0, PM_NOREMOVE);  // makes the queue exist
}
void plugin_pump(unsigned ms) {
   uint64_t until = now_ms() + ms;
   for (;;) {
      MSG m;
      while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) {
         TranslateMessage(&m);
         DispatchMessageW(&m);
         if (ms && now_ms() >= until) return;
      }
      uint64_t t = now_ms();
      if (t >= until) return;
      MsgWaitForMultipleObjects(0, NULL, FALSE, (DWORD)(until - t), QS_ALLINPUT);
   }
}
uint64_t file_stamp(const char *path) {
   wchar_t *w = wide(path);
   if (!w) return 0;
   WIN32_FILE_ATTRIBUTE_DATA a;
   BOOL ok = GetFileAttributesExW(w, GetFileExInfoStandard, &a);
   free(w);
   if (!ok) return 0;
   uint64_t t = ((uint64_t)a.ftLastWriteTime.dwHighDateTime << 32) | a.ftLastWriteTime.dwLowDateTime;
   return t ^ ((uint64_t)a.nFileSizeLow << 20);
}
bool run_probe(const char *self, const char *path, const char *out, unsigned ms) {
   Buf b = {0};
   buf_str(&b, "\"");
   buf_str(&b, self);
   buf_str(&b, "\" --probe \"");
   buf_str(&b, path);  // a Windows path cannot contain a quote
   buf_str(&b, "\" \"");
   buf_str(&b, out);
   buf_str(&b, "\"");
   wchar_t *cmd = wide(b.s);
   free(b.s);
   if (!cmd) return true;
   STARTUPINFOW        si;
   PROCESS_INFORMATION pi;
   memset(&si, 0, sizeof si);
   memset(&pi, 0, sizeof pi);
   si.cb = sizeof si;
   // A job, so anything the plugin itself starts goes with it.
   HANDLE job = CreateJobObjectW(NULL, NULL);
   if (job) {
      JOBOBJECT_EXTENDED_LIMIT_INFORMATION li;
      memset(&li, 0, sizeof li);
      li.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      SetInformationJobObject(job, JobObjectExtendedLimitInformation, &li, sizeof li);
   }
   if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, NULL,
                      &si, &pi)) {
      if (job) AssignProcessToJobObject(job, pi.hProcess);
      ResumeThread(pi.hThread);
      if (WaitForSingleObject(pi.hProcess, ms) != WAIT_OBJECT_0) TerminateProcess(pi.hProcess, 1);
      WaitForSingleObject(pi.hProcess, 2000);
      CloseHandle(pi.hThread);
      CloseHandle(pi.hProcess);
   }
   if (job) CloseHandle(job);
   free(cmd);
   return true;
}
void file_remove(const char *path) {
   wchar_t *w = wide(path);
   if (w) DeleteFileW(w);
   free(w);
}
void quit_now(int code) { TerminateProcess(GetCurrentProcess(), (UINT)code); }
int other_plugin_dirs(char **out, int n, int max) {
   // Second disks and the older folders that many installers still offer.
   static const char *subs[] = {"VST3", "VST3 Plugins", "VST Plugins", "VSTPlugins",
                                "Program Files\\Common Files\\VST3", "Program Files\\VST3",
                                "Program Files\\VSTPlugins", "Program Files\\Steinberg\\VSTPlugins"};
   DWORD all = GetLogicalDrives();
   for (int d = 0; d < 26; d++) {
      wchar_t wroot[] = {(wchar_t)(L'A' + d), L':', L'\\', 0};
      if (!(all & (1u << d)) || GetDriveTypeW(wroot) != DRIVE_FIXED) continue;
      char root[] = {(char)('A' + d), ':', '\\', 0};
      for (size_t i = 0; i < sizeof subs / sizeof *subs && n < max; i++) {
         Buf b = {0};
         buf_str(&b, root);
         buf_str(&b, subs[i]);
         out[n++] = b.s;
      }
   }
   return n;
}
void wait_for_parent(void) {
   HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
   // Peeked, not read: a read that waits holds the pipe, and a plugin's DLL that
   // asks about stdin while it loads would wait with it.
   DWORD n;
   char  b[64];
   while (PeekNamedPipe(in, NULL, 0, NULL, &n, NULL)) {
      if (n) ReadFile(in, b, n < sizeof b ? n : sizeof b, &n, NULL);
      else Sleep(200);
   }
}
char *notes_dir(void) {
   char *base = env_get("LOCALAPPDATA");
   if (!base) return NULL;
   char *d = path_join(base, "SoupJamHelper");
   free(base);
   wchar_t *w = wide(d);
   if (w) CreateDirectoryW(w, NULL);
   free(w);
   return d;
}

static char lib_err[512];
void *lib_open(const char *path) {
   wchar_t *w = wide(path);
   if (!w) {
      snprintf(lib_err, sizeof lib_err, "the path is not valid UTF-8");
      return NULL;
   }
   // ALTERED_SEARCH_PATH makes a plugin's own helper DLLs, kept next to it in
   // its bundle, load from there instead of failing to be found.
   HMODULE h = LoadLibraryExW(w, NULL, LOAD_WITH_ALTERED_SEARCH_PATH);
   free(w);
   if (!h) {
      DWORD e = GetLastError();
      int   k = snprintf(lib_err, sizeof lib_err, "error %lu: ", (unsigned long)e);
      if (k < 0) k = 0;
      FormatMessageA(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL, e, 0,
                     lib_err + k, (DWORD)(sizeof lib_err - (size_t)k), NULL);
      if (e == ERROR_BAD_EXE_FORMAT)
         snprintf(lib_err, sizeof lib_err, "it is a 32-bit plug-in; install its 64-bit version (error 193)");
      if (e == ERROR_MOD_NOT_FOUND)
         snprintf(lib_err, sizeof lib_err, "a file it needs is missing, often the Microsoft Visual C++ runtime (error 126)");
      for (char *p = lib_err; *p; p++)
         if (*p == '\r' || *p == '\n') *p = ' ';
   }
   return (void *)h;
}
void *lib_sym(void *lib, const char *name) {
   FARPROC f = GetProcAddress((HMODULE)lib, name);
   void   *p;
   // A function pointer and a data pointer are the same width here; memcpy says
   // so without the cast warning.
   memcpy(&p, &f, sizeof p);
   return p;
}
void        lib_close(void *lib) { if (lib) FreeLibrary((HMODULE)lib); }
const char *lib_error(void) { return lib_err; }

struct Dir {
   HANDLE           h;
   WIN32_FIND_DATAW fd;
   bool             first;
   char            *name;
};
Dir *dir_open(const char *path) {
   size_t n = strlen(path);
   char  *pat = xmalloc(n + 3);
   memcpy(pat, path, n);
   memcpy(pat + n, "/*", 3);
   wchar_t *w = wide(pat);
   free(pat);
   if (!w) return NULL;
   Dir *d = xmalloc(sizeof *d);
   memset(d, 0, sizeof *d);
   d->h = FindFirstFileW(w, &d->fd);
   free(w);
   if (d->h == INVALID_HANDLE_VALUE) {
      free(d);
      return NULL;
   }
   d->first = true;
   return d;
}
const char *dir_next(Dir *d) {
   for (;;) {
      if (!d->first && !FindNextFileW(d->h, &d->fd)) return NULL;
      d->first = false;
      if (!wcscmp(d->fd.cFileName, L".") || !wcscmp(d->fd.cFileName, L"..")) continue;
      free(d->name);
      d->name = narrow(d->fd.cFileName);
      if (d->name) return d->name;
   }
}
void dir_close(Dir *d) {
   if (!d) return;
   FindClose(d->h);
   free(d->name);
   free(d);
}

FILE *file_open(const char *path, const char *mode) {
   wchar_t *wp = wide(path), *wm = wide(mode);
   FILE    *f = (wp && wm) ? _wfopen(wp, wm) : NULL;
   free(wp);
   free(wm);
   return f;
}

static DWORD attrs(const char *p) {
   wchar_t *w = wide(p);
   if (!w) return INVALID_FILE_ATTRIBUTES;
   DWORD a = GetFileAttributesW(w);
   free(w);
   return a;
}
bool is_dir(const char *p) {
   DWORD a = attrs(p);
   return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}
bool is_file(const char *p) {
   DWORD a = attrs(p);
   return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY) &&
          !(a & FILE_ATTRIBUTE_DEVICE);
}

// GetFullPathNameW only tidies the text of a path. Opening the thing and asking
// for its final name also follows junctions and symbolic links, so a link
// inside the site folder that points out of it is caught by path_inside, and a
// reserved device name (NUL, COM1, AUX.html) is refused because it is not a
// file on a disk at all.
char *path_real(const char *path) {
   wchar_t *w = wide(path);
   if (!w) return NULL;
   wchar_t full[32768];
   DWORD   n = GetFullPathNameW(w, sizeof full / sizeof *full, full, NULL);
   free(w);
   if (n == 0 || n >= sizeof full / sizeof *full) return NULL;
   HANDLE h = CreateFileW(full, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                          OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
   if (h == INVALID_HANDLE_VALUE) return NULL;
   wchar_t fin[32768];
   DWORD   kind = GetFileType(h);
   DWORD   m = GetFinalPathNameByHandleW(h, fin, sizeof fin / sizeof *fin,
                                         FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
   CloseHandle(h);
   if (kind != FILE_TYPE_DISK || m == 0 || m >= sizeof fin / sizeof *fin) return NULL;
   const wchar_t *p = fin;
   wchar_t        unc[32768];
   if (!wcsncmp(p, L"\\\\?\\UNC\\", 8)) {
      unc[0] = L'\\';
      unc[1] = L'\\';
      wcsncpy(unc + 2, p + 8, sizeof unc / sizeof *unc - 3);
      unc[sizeof unc / sizeof *unc - 1] = 0;
      p = unc;
   } else if (!wcsncmp(p, L"\\\\?\\", 4)) {
      p += 4;
   }
   char *s = narrow(p);
   if (!s) return NULL;
   slashes(s);
   size_t k = strlen(s);
   while (k > 3 && s[k - 1] == '/') s[--k] = 0;  // keep "C:/"
   return s;
}
bool path_inside(const char *root, const char *p) {
   size_t n = strlen(root);
   if (_strnicmp(root, p, n)) return false;
   return p[n] == 0 || p[n] == '/' || (n && root[n - 1] == '/');
}

void mutex_init(Mutex *m) { InitializeSRWLock((PSRWLOCK)m); }
void mutex_lock(Mutex *m) { AcquireSRWLockExclusive((PSRWLOCK)m); }
void mutex_unlock(Mutex *m) { ReleaseSRWLockExclusive((PSRWLOCK)m); }
void cond_init(Cond *c) { InitializeConditionVariable((PCONDITION_VARIABLE)c); }
void cond_wait(Cond *c, Mutex *m) {
   SleepConditionVariableSRW((PCONDITION_VARIABLE)c, (PSRWLOCK)m, INFINITE, 0);
}
void cond_broadcast(Cond *c) { WakeAllConditionVariable((PCONDITION_VARIABLE)c); }

typedef struct {
   void (*fn)(void *);
   void *arg;
} Start;
static unsigned __stdcall trampoline(void *p) {
   Start s = *(Start *)p;
   free(p);
   s.fn(s.arg);
   return 0;
}
bool thread_start(void (*fn)(void *), void *arg) {
   Start *s = xmalloc(sizeof *s);
   s->fn = fn;
   s->arg = arg;
   // _beginthreadex rather than CreateThread, so the C runtime sets up its
   // per-thread state for a thread that calls into it.
   uintptr_t h = _beginthreadex(NULL, 0, trampoline, s, 0, NULL);
   if (!h) {
      free(s);
      return false;
   }
   CloseHandle((HANDLE)h);
   return true;
}

#else
// ================================================================ POSIX

#include <dirent.h>
#include <dlfcn.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <arpa/inet.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/wait.h>
#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <mach-o/dyld.h>
#endif

void compat_args(int *argc, char ***argv) { (void)argc; (void)argv; }
void compat_console(void) {}

// A signal handler may call almost nothing, and releasing held keys means
// talking to X. So the signals are blocked everywhere and one thread waits for
// them with sigwait, where any ordinary code may run.
static void (*quit_fn)(void) = NULL;
static sigset_t quit_set;
static void quit_thread(void *arg) {
   (void)arg;
   int sig = 0;
   sigwait(&quit_set, &sig);
   if (quit_fn) quit_fn();
   fflush(stdout);
   _exit(0);
}
void compat_on_quit(void (*fn)(void)) {
   quit_fn = fn;
   sigemptyset(&quit_set);
   sigaddset(&quit_set, SIGINT);
   sigaddset(&quit_set, SIGTERM);
   sigaddset(&quit_set, SIGHUP);
   // Threads started after this inherit the mask, so call it early.
   pthread_sigmask(SIG_BLOCK, &quit_set, NULL);
   thread_start(quit_thread, NULL);
}

bool net_init(void) {
   // A client that hangs up mid-reply would otherwise kill the whole program
   // with SIGPIPE on the next send.
   signal(SIGPIPE, SIG_IGN);
   return true;
}
sock_t net_listen_loopback(int port) {
   int s = socket(AF_INET, SOCK_STREAM, 0);
   if (s < 0) return BAD_SOCK;
   int one = 1;
   setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
   struct sockaddr_in addr = {0};
   addr.sin_family = AF_INET;
   addr.sin_port = htons((uint16_t)port);
   addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
   if (bind(s, (struct sockaddr *)&addr, sizeof addr) < 0 || listen(s, 64) < 0) {
      int e = errno;
      close(s);
      errno = e;
      return BAD_SOCK;
   }
   return s;
}
sock_t net_connect_loopback(int port) {
   int s = socket(AF_INET, SOCK_STREAM, 0);
   if (s < 0) return BAD_SOCK;
#if defined(SO_NOSIGPIPE)
   int one = 1;
   setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
   struct sockaddr_in addr = {0};
   addr.sin_family = AF_INET;
   addr.sin_port = htons((uint16_t)port);
   addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
   if (connect(s, (struct sockaddr *)&addr, sizeof addr) < 0) {
      close(s);
      return BAD_SOCK;
   }
   return s;
}
sock_t net_accept(sock_t srv) {
   for (;;) {
      int c = accept(srv, NULL, NULL);
      if (c >= 0) {
         int one = 1;
         setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
#if defined(SO_NOSIGPIPE)
         setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
         return c;
      }
      if (errno == EINTR || errno == ECONNABORTED) continue;
      if (errno == EMFILE || errno == ENFILE || errno == ENOBUFS || errno == ENOMEM) {
         sleep_ms(50);
         continue;
      }
      return BAD_SOCK;
   }
}
void sock_close(sock_t s) { close(s); }
void sock_timeouts(sock_t s, int recv_ms, int send_ms) {
   struct timeval r = {recv_ms / 1000, (recv_ms % 1000) * 1000};
   struct timeval w = {send_ms / 1000, (send_ms % 1000) * 1000};
   setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &r, sizeof r);
   setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &w, sizeof w);
}
long sock_recv(sock_t s, void *p, size_t n) {
   for (;;) {
      ssize_t k = recv(s, p, n, 0);
      if (k < 0 && errno == EINTR) continue;
      return (long)k;
   }
}
long sock_send(sock_t s, const void *p, size_t n) {
   for (;;) {
      ssize_t k = send(s, p, n, 0);
      if (k < 0 && errno == EINTR) continue;
      return (long)k;
   }
}
const char *net_error(void) { return strerror(errno); }

bool random_bytes(void *out, size_t n) {
   FILE *f = fopen("/dev/urandom", "rb");
   if (!f) return false;
   bool okay = fread(out, 1, n, f) == n;
   fclose(f);
   return okay;
}

char *exe_path(const char *argv0) {
   char buf[4096];
#if defined(__APPLE__)
   uint32_t size = sizeof buf;
   if (_NSGetExecutablePath(buf, &size) == 0) {
      char *real = realpath(buf, NULL);
      if (real) return real;
      return xstrdup(buf);
   }
#else
   ssize_t n = readlink("/proc/self/exe", buf, sizeof buf - 1);
   if (n > 0) {
      buf[n] = 0;
      return xstrdup(buf);
   }
#endif
   return xstrdup(argv0);
}

void open_browser(const char *url) {
   // The address is built from a number by the caller, never from a request,
   // so it holds nothing a shell would treat specially.
   char cmd[512];
#if defined(__APPLE__)
   snprintf(cmd, sizeof cmd, "open '%s' >/dev/null 2>&1 &", url);
#else
   snprintf(cmd, sizeof cmd, "xdg-open '%s' >/dev/null 2>&1 &", url);
#endif
   if (system(cmd) != 0 && verbose) say("could not open a browser; do it by hand");
}

// Runs a program and gives its exit code; 127 when there is no such program.
static int run_quiet(char *const args[]) {
   pid_t pid = fork();
   if (pid < 0) return 127;
   if (!pid) {
      int null = open("/dev/null", O_RDWR);
      if (null >= 0) {
         dup2(null, 0);
         dup2(null, 1);
         dup2(null, 2);
      }
      execvp(args[0], args);
      _exit(127);
   }
   int st;
   while (waitpid(pid, &st, 0) < 0)
      if (errno != EINTR) return 127;
   return WIFEXITED(st) ? WEXITSTATUS(st) : 1;
}
int ask_owner(const char *title, const char *text) {
#if defined(__APPLE__)
   // The words go in as arguments, never into the script. "No" is the default.
   char *args[] = {"/usr/bin/osascript",
                   "-e", "on run a",
                   "-e", "tell current application to activate",
                   "-e", "set r to display dialog (item 2 of a) with title (item 1 of a) buttons {\"No\", \"Allow\"} default button \"No\" with icon caution giving up after 120",
                   "-e", "if button returned of r is not \"Allow\" then error number 1",
                   "-e", "end run",
                   (char *)title, (char *)text, NULL};
   int code = run_quiet(args);
   return code == 127 ? -1 : code == 0;
#else
   char *zen[] = {"zenity", "--question", "--no-markup", "--default-cancel", "--width=420", "--title", (char *)title, "--text", (char *)text, NULL};
   char *kde[] = {"kdialog", "--title", (char *)title, "--warningyesno", (char *)text, NULL};
   int   code = run_quiet(zen);
   if (code == 127) code = run_quiet(kde);
   return code == 127 ? -1 : code == 0;
#endif
}

char *env_get(const char *name) {
   const char *v = getenv(name);
   return (v && *v) ? xstrdup(v) : NULL;
}
char path_list_sep(void) { return ':'; }

uint64_t now_ms(void) {
   struct timespec ts;
   clock_gettime(CLOCK_MONOTONIC, &ts);
   return (uint64_t)ts.tv_sec * 1000u + (uint64_t)(ts.tv_nsec / 1000000);
}
void sleep_ms(unsigned ms) {
   struct timespec ts = {ms / 1000, (long)(ms % 1000) * 1000000L};
   while (nanosleep(&ts, &ts) < 0 && errno == EINTR) {}
}

static __thread char lib_err[512];
void *lib_open(const char *path) {
   void *h = dlopen(path, RTLD_LOCAL | RTLD_NOW);
   if (!h) {
      const char *e = dlerror();
      snprintf(lib_err, sizeof lib_err, "%s", e ? e : "dlopen failed");
   }
   return h;
}
void       *lib_sym(void *lib, const char *name) { return dlsym(lib, name); }
void        lib_close(void *lib) { if (lib) dlclose(lib); }
const char *lib_error(void) { return lib_err; }

struct Dir {
   DIR *d;
};
Dir *dir_open(const char *path) {
   DIR *d = opendir(path);
   if (!d) return NULL;
   Dir *o = xmalloc(sizeof *o);
   o->d = d;
   return o;
}
const char *dir_next(Dir *d) {
   struct dirent *e;
   while ((e = readdir(d->d)))
      if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..")) return e->d_name;
   return NULL;
}
void dir_close(Dir *d) {
   if (!d) return;
   closedir(d->d);
   free(d);
}

FILE *file_open(const char *path, const char *mode) { return fopen(path, mode); }

bool is_dir(const char *p) {
   struct stat st;
   return stat(p, &st) == 0 && S_ISDIR(st.st_mode);
}
bool is_file(const char *p) {
   struct stat st;
   return stat(p, &st) == 0 && S_ISREG(st.st_mode);
}

char *path_real(const char *path) {
   char *r = realpath(path, NULL);
   if (!r) return NULL;
   size_t k = strlen(r);
   while (k > 1 && r[k - 1] == '/') r[--k] = 0;
   return r;
}
bool path_inside(const char *root, const char *p) {
   size_t n = strlen(root);
   if (strncmp(root, p, n)) return false;
   return p[n] == 0 || p[n] == '/' || (n && root[n - 1] == '/');
}

void mutex_init(Mutex *m) { pthread_mutex_init(m, NULL); }
void mutex_lock(Mutex *m) { pthread_mutex_lock(m); }
void mutex_unlock(Mutex *m) { pthread_mutex_unlock(m); }
void cond_init(Cond *c) { pthread_cond_init(c, NULL); }
void cond_wait(Cond *c, Mutex *m) { pthread_cond_wait(c, m); }
void cond_broadcast(Cond *c) { pthread_cond_broadcast(c); }

typedef struct {
   void (*fn)(void *);
   void *arg;
} Start;
static void *trampoline(void *p) {
   Start s = *(Start *)p;
   free(p);
   s.fn(s.arg);
   return NULL;
}
bool thread_start(void (*fn)(void *), void *arg) {
   Start *s = xmalloc(sizeof *s);
   s->fn = fn;
   s->arg = arg;
   pthread_attr_t at;
   pthread_attr_init(&at);
   pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED);
   pthread_t t;
   int       e = pthread_create(&t, &at, trampoline, s);
   pthread_attr_destroy(&at);
   if (e) {
      free(s);
      return false;
   }
   return true;
}


void plugin_thread_init(void) {}
void plugin_pump(unsigned ms) {
#if defined(__APPLE__)
   // Mac plugins do their later work on the main thread's run loop, which is
   // the thread this program keeps for them.
   uint64_t until = now_ms() + ms;
   do {
      uint64_t t = now_ms();
      double   left = t < until ? (double)(until - t) / 1000.0 : 0;
      if (CFRunLoopRunInMode(kCFRunLoopDefaultMode, left, false) == kCFRunLoopRunFinished && left > 0)
         sleep_ms(10);
   } while (now_ms() < until);
#else
   (void)ms;
#endif
}
uint64_t file_stamp(const char *path) {
   struct stat st;
   if (stat(path, &st)) return 0;
   return ((uint64_t)st.st_mtime << 24) ^ (uint64_t)st.st_size ^ ((uint64_t)st.st_ino << 8);
}
bool run_probe(const char *self, const char *path, const char *out, unsigned ms) {
   char *args[] = {(char *)self, "--probe", (char *)path, (char *)out, NULL};
   pid_t pid = fork();
   if (pid < 0) return false;
   if (!pid) {
      // Only calls that are safe between fork and exec. Its own group, so that
      // whatever the plugin starts can be stopped with it.
      setpgid(0, 0);
      int null = open("/dev/null", O_RDWR);
      if (null >= 0) {
         dup2(null, 0);
         dup2(null, 1);
         dup2(null, 2);
      }
      execv(self, args);
      _exit(127);
   }
   setpgid(pid, pid);
   uint64_t until = now_ms() + ms;
   int      st;
   while (waitpid(pid, &st, WNOHANG) == 0) {
      if (now_ms() >= until) {
         kill(-pid, SIGKILL);
         kill(pid, SIGKILL);
         waitpid(pid, &st, 0);
         return true;
      }
      sleep_ms(10);
   }
   kill(-pid, SIGKILL);
   return true;
}
void file_remove(const char *path) { remove(path); }
void quit_now(int code) { _exit(code); }
int  other_plugin_dirs(char **out, int n, int max) {
#if !defined(__APPLE__)
   if (n < max) out[n++] = xstrdup("/usr/lib64/vst3");
   if (n < max) out[n++] = xstrdup("/usr/local/lib64/vst3");
#else
   (void)out; (void)max;
#endif
   return n;
}
void wait_for_parent(void) {
   char b[64];
   ssize_t n;
   while ((n = read(0, b, sizeof b)) > 0 || (n < 0 && errno == EINTR)) {}
}
char *notes_dir(void) {
   char *home = env_get("HOME");
   if (!home) return NULL;
#if defined(__APPLE__)
   char *lib = path_join(home, "Library");
   mkdir(lib, 0700);
   char *up = path_join(lib, "Application Support");
   free(lib);
#else
   char *up = path_join(home, ".cache");
#endif
   free(home);
   mkdir(up, 0700);
   char *d = path_join(up, "SoupJamHelper");
   free(up);
   mkdir(d, 0700);
   if (is_dir(d)) return d;
   free(d);
   return NULL;
}

#endif
