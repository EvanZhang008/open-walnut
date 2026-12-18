// An LD_PRELOAD shim for tests (tests/helpers/walslow.ts): a slow disk under one database's WAL.
//
// While the file named by WALSLOW_FLAG exists, every write to the file named by WALSLOW_FILE (a
// database's -wal, by its full path) sleeps WALSLOW_MS first, on whichever thread makes it. Each
// such write the process's main thread makes (the JS loop's thread, where the thread id is the
// process id) also appends one byte to WALSLOW_LOG, so a test can count the WAL writes its loop
// made apart from those of its worker threads. With the flag absent the shim only forwards.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <unistd.h>

static ssize_t (*real_write)(int, const void *, size_t);
static ssize_t (*real_pwrite)(int, const void *, size_t, off_t);
static ssize_t (*real_pwrite64)(int, const void *, size_t, off_t);

static int is_target(int fd) {
  const char *want = getenv("WALSLOW_FILE");
  if (!want) return 0;
  char link[64], path[4096];
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  ssize_t n = readlink(link, path, sizeof path - 1);
  if (n <= 0) return 0;
  path[n] = 0;
  return strcmp(path, want) == 0;
}

static void note_main_thread_write(void) {
  if (syscall(SYS_gettid) != getpid()) return;
  const char *log = getenv("WALSLOW_LOG");
  if (!log) return;
  int fd = open(log, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
  if (fd < 0) return;
  if (!real_write) real_write = dlsym(RTLD_NEXT, "write");
  real_write(fd, "m", 1);
  close(fd);
}

static void maybe_slow(int fd) {
  const char *flag = getenv("WALSLOW_FLAG");
  if (!flag || access(flag, F_OK) != 0 || !is_target(fd)) return;
  note_main_thread_write();
  const char *ms = getenv("WALSLOW_MS");
  usleep((useconds_t)(ms ? atoi(ms) : 50) * 1000);
}

ssize_t pwrite64(int fd, const void *buf, size_t count, off_t offset) {
  if (!real_pwrite64) real_pwrite64 = dlsym(RTLD_NEXT, "pwrite64");
  maybe_slow(fd);
  return real_pwrite64(fd, buf, count, offset);
}

ssize_t pwrite(int fd, const void *buf, size_t count, off_t offset) {
  if (!real_pwrite) real_pwrite = dlsym(RTLD_NEXT, "pwrite");
  maybe_slow(fd);
  return real_pwrite(fd, buf, count, offset);
}

ssize_t write(int fd, const void *buf, size_t count) {
  if (!real_write) real_write = dlsym(RTLD_NEXT, "write");
  maybe_slow(fd);
  return real_write(fd, buf, count);
}
