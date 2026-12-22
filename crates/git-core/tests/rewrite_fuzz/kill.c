// Kills git at the KILL_AT-th call that changes the disk, and creates KILL_FILE to say so.
// See docs/DEVELOPMENT.md.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
static int count;
static void tick(void) {
  const char *at = getenv("KILL_AT");
  if (!at || ++count != atoi(at)) return;
  const char *file = getenv("KILL_FILE");
  int (*real)(const char *, int, ...) = dlsym(RTLD_NEXT, "open");
  if (file) close(real(file, O_CREAT | O_WRONLY, 0644));
  kill(getpid(), SIGKILL);
}
#define WRAP(ret, name, params, args) ret name params { static ret (*real) params; if (!real) real = dlsym(RTLD_NEXT, #name); tick(); return real args; }
WRAP(int, rename, (const char *a, const char *b), (a, b))
WRAP(int, unlink, (const char *a), (a))
WRAP(int, rmdir, (const char *a), (a))
WRAP(int, mkdir, (const char *a, mode_t m), (a, m))
WRAP(int, symlink, (const char *a, const char *b), (a, b))
WRAP(int, link, (const char *a, const char *b), (a, b))
WRAP(ssize_t, write, (int fd, const void *b, size_t n), (fd, b, n))
#define OPEN(name) int name(const char *p, int f, ...) { static int (*real)(const char *, int, ...); if (!real) real = dlsym(RTLD_NEXT, #name); mode_t m = 0; if (f & O_CREAT) { va_list v; va_start(v, f); m = va_arg(v, int); va_end(v); tick(); } return real(p, f, m); }
OPEN(open)
OPEN(open64)
