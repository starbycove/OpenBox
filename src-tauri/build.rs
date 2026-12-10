fn main() {
    // tauri-build 2.7 links its Windows resource, including the Common Controls
    // v6 manifest, into application binaries only. The tray menu imports
    // TaskDialogIndirect and SetWindowSubclass, which exist only in comctl32 6.
    // `cargo test --lib` was therefore activating comctl32 5.82 and exiting with
    // STATUS_ENTRYPOINT_NOT_FOUND before main. Keep the icon and version resource
    // on the app binary, and attach the v6 manifest to every Windows target.
    let attrs = tauri_build::Attributes::new()
        .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    tauri_build::try_build(attrs).expect("failed to run tauri build script");
    embed_common_controls_v6_manifest();
}

const COMMON_CONTROLS_V6_MANIFEST: &str = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
"#;

fn embed_common_controls_v6_manifest() {
    if std::env::var("CARGO_CFG_TARGET_OS").ok().as_deref() != Some("windows") {
        return;
    }
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let rc_path = std::path::PathBuf::from(&out_dir).join("openbox-comctl-v6.rc");
    // Resource 1 of type 24 is the process manifest. Quote each line the way
    // the resource compiler expects a string table entry.
    let mut rc = String::from("1 24\n{\n");
    for line in COMMON_CONTROLS_V6_MANIFEST.lines() {
        rc.push('"');
        rc.push(' ');
        for ch in line.trim().chars() {
            if ch == '"' {
                rc.push('"');
            }
            rc.push(ch);
        }
        rc.push(' ');
        rc.push('"');
        rc.push('\n');
    }
    rc.push_str("}\n");
    std::fs::write(&rc_path, rc).expect("write Common Controls v6 resource script");
    embed_resource::compile_for_everything(&rc_path, embed_resource::NONE)
        .manifest_required()
        .expect("embed Common Controls v6 manifest");
}
