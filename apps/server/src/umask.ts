// X5: every file the app makes is owner-only (0600, folders 0700): the
// live database and its -wal and -shm files, the lock file and anything
// later. main.ts imports this module first, so it runs before any other
// module of the app does.
process.umask(0o077);
