// `pw_properties_new` for screen_audio.rs's PipeWire forwarders. It's variadic, which stable Rust
// can't define, and PipeWire's own modules (ALSA's plugin loads them in our process) pass it real
// key/value lists ending in NULL.
#include <stdarg.h>
#include <stddef.h>

void *novarum_pipewire_symbol(const char *name);

void *pw_properties_new(const char *key, ...) {
  void *(*new_properties)(const char *, ...) = novarum_pipewire_symbol("pw_properties_new");
  int (*set)(void *, const char *, const char *) = novarum_pipewire_symbol("pw_properties_set");
  if (!new_properties || !set) return NULL;
  void *properties = new_properties(NULL);
  va_list args;
  va_start(args, key);
  for (; key && properties; key = va_arg(args, const char *))
    set(properties, key, va_arg(args, const char *));
  va_end(args);
  return properties;
}
