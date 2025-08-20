fn main() {
    // 当图标或配置变更时强制重新构建以刷新应用图标
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
