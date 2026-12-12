fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();

    // The Windows .exe carries the app icon itself; the installer's shortcuts and the taskbar use it.
    if target_os == "windows" {
        let mut resource = winresource::WindowsResource::new();
        resource.set_icon("packaging/icons/icon.ico");
        resource
            .compile()
            .expect("failed to embed the Windows icon");
    }

    if target_os == "linux" {
        println!("cargo:rerun-if-changed=src/state/pipewire_properties.c");
        cc::Build::new()
            .file("src/state/pipewire_properties.c")
            .compile("pipewire_properties");
    }

    // screencapturekit's Swift bridge links @rpath/libswift*.dylib, but Cargo doesn't pass a
    // dependency's link args on to our binary, so without these dyld can't find the Swift runtime
    // and kills the app at launch. ScreenCaptureKit is weak so macOS 12.0-12.2 still starts.
    if target_os == "macos" {
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
        // libwebrtc's ObjC categories (`NSString (StdString)`) only load with -ObjC; without them
        // WebRTC's signaling thread aborts on an unrecognized selector once a call starts
        println!("cargo:rustc-link-arg=-ObjC");
    }
}
