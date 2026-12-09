/* Windows' rename on Linux, for tests/pack.mjs: rename() onto a file that exists fails (EEXIST), as the C runtime's
 * rename does on Windows. Loaded with LD_PRELOAD; it acts in the engine's asset packer (cwpack) only, so the test
 * runs the packer as it behaves on Windows and everything else (node, luac) as usual.
 *
 *   cc -shared -fPIC -o windows-rename.so tests/windows-rename.c -ldl */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

int rename(const char *from, const char *to) {
  static int (*real)(const char *, const char *);
  if (!real) real = (int (*)(const char *, const char *))dlsym(RTLD_NEXT, "rename");
  struct stat st;
  if (!strcmp(program_invocation_short_name, "cwpack") && stat(to, &st) == 0) {
    errno = EEXIST;
    return -1;
  }
  return real(from, to);
}
