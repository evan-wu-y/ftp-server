// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use tokio::runtime::Runtime;
use tokio::sync::oneshot;
use unftp_sbe_fs::Filesystem;

// FTP Server 句柄
pub struct FtpHandle {
    is_running: Arc<Mutex<bool>>,
    shutdown_sender: Arc<Mutex<Option<oneshot::Sender<()>>>>,
    server_thread: Arc<Mutex<Option<JoinHandle<()>>>>,
}

impl FtpHandle {
    pub fn new() -> Self {
        FtpHandle {
            is_running: Arc::new(Mutex::new(false)),
            shutdown_sender: Arc::new(Mutex::new(None)),
            server_thread: Arc::new(Mutex::new(None)),
        }
    }

    pub fn start(
        &self,
        host: String,
        port: u16,
        root: String,
        users: Vec<(String, String)>,
        allow_anonymous: bool,
        _max_connections: Option<u32>,
        _max_connections_per_ip: Option<u32>,
        _permissions: Option<String>,
    ) {
        println!("开始启动 FTP 服务器...");

        let mut running_guard = self.is_running.lock().unwrap();
        if *running_guard {
            println!("FTP Server 已经在运行中");
            return;
        }

        let root_path = PathBuf::from(&root);
        println!("使用根目录: {:?}", root_path);

        // 构建认证器（内存用户名密码表）
        let mut credential_map: HashMap<String, String> = HashMap::new();
        for (u, p) in users {
            credential_map.insert(u, p);
        }

        // 使用 libunftp 构建服务器，并配置文件系统与欢迎语
        let mut builder =
            libunftp::ServerBuilder::new(Box::new(move || Filesystem::new(root_path.clone())))
                .greeting("欢迎来到 Rust Tauri FTP Server!");

        // 如果不允许匿名，则配置一个自定义认证器；若允许匿名则不设置认证器（默认允许匿名）
        if !allow_anonymous {
            // 自定义认证器：校验用户名密码是否匹配 credential_map
            #[derive(Clone, Debug)]
            struct InMemoryAuthenticator {
                users: Arc<HashMap<String, String>>,
            }

            #[async_trait::async_trait]
            impl libunftp::auth::Authenticator<libunftp::auth::DefaultUser> for InMemoryAuthenticator {
                async fn authenticate(
                    &self,
                    username: &str,
                    creds: &libunftp::auth::Credentials,
                ) -> Result<libunftp::auth::DefaultUser, libunftp::auth::AuthenticationError>
                {
                    if let Some(expected) = self.users.get(username) {
                        if let Some(pass) = &creds.password {
                            if expected == pass {
                                return Ok(libunftp::auth::DefaultUser);
                            }
                        }
                        return Err(libunftp::auth::AuthenticationError::BadPassword);
                    }
                    Err(libunftp::auth::AuthenticationError::BadUser)
                }
            }

            let authenticator = InMemoryAuthenticator {
                users: Arc::new(credential_map),
            };
            builder = builder.authenticator(Arc::new(authenticator));
        }

        // 连接数限制（如果 API 可用则配置；否则忽略）
        // 注意：libunftp 0.20 可能未提供内置的连接限制器；保留占位若后续升级可用
        let server = match builder.build() {
            Ok(s) => {
                println!("FTP 服务器构建成功");
                s
            }
            Err(e) => {
                eprintln!("FTP 服务器构建失败: {}", e);
                return;
            }
        };

        let addr = format!("{}:{}", host, port);
        let addr_clone = addr.clone();
        let is_running_clone = self.is_running.clone();
        let shutdown_sender_clone = self.shutdown_sender.clone();

        // 创建关闭信号通道
        let (shutdown_tx, shutdown_rx) = oneshot::channel();

        // 存储关闭发送器
        {
            let mut sender_guard = self.shutdown_sender.lock().unwrap();
            *sender_guard = Some(shutdown_tx);
        }

        *running_guard = true;
        println!("设置运行状态为 true，准备启动线程");

        let handle = thread::spawn(move || {
            println!("FTP 服务器线程已启动");
            let runtime = Runtime::new().unwrap();
            runtime.block_on(async move {
                println!("正在启动 FTP Server 监听 {}", addr_clone);

                // 使用 tokio::select! 来同时监听服务器和关闭信号
                tokio::select! {
                    result = server.listen(addr_clone.clone()) => {
                        match result {
                            Ok(_) => {
                                println!("FTP Server 在 {} 上正常结束", addr_clone);
                            }
                            Err(e) => {
                                eprintln!("FTP Server 启动失败: {}", e);
                            }
                        }
                    }
                    _ = shutdown_rx => {
                        println!("收到关闭信号，FTP Server 正在关闭...");
                    }
                }

                // 重置运行状态
                if let Ok(mut running) = is_running_clone.lock() {
                    *running = false;
                }

                // 清理关闭发送器
                if let Ok(mut sender) = shutdown_sender_clone.lock() {
                    *sender = None;
                }
            });
        });

        // 存储线程句柄
        {
            let mut thread_guard = self.server_thread.lock().unwrap();
            *thread_guard = Some(handle);
        }

        println!("FTP 服务器启动线程已创建");
    }

    pub fn stop(&self) {
        let running_guard = self.is_running.lock().unwrap();
        if !*running_guard {
            println!("FTP Server 未在运行");
            return;
        }
        drop(running_guard);

        println!("正在停止 FTP Server...");

        // 发送关闭信号
        {
            let mut sender_guard = self.shutdown_sender.lock().unwrap();
            if let Some(sender) = sender_guard.take() {
                if sender.send(()).is_ok() {
                    println!("关闭信号已发送");
                } else {
                    println!("发送关闭信号失败");
                }
            }
        }

        // 等待线程结束
        {
            let mut thread_guard = self.server_thread.lock().unwrap();
            if let Some(handle) = thread_guard.take() {
                println!("等待服务器线程结束...");
                if handle.join().is_ok() {
                    println!("服务器线程已结束");
                } else {
                    println!("等待服务器线程结束时出错");
                }
            }
        }

        // 确保状态被重置
        {
            let mut running_guard = self.is_running.lock().unwrap();
            *running_guard = false;
        }

        println!("FTP Server 已完全停止");
    }
}

#[tauri::command]
fn start_ftp_server(
    state: tauri::State<'_, FtpHandle>,
    host: String,
    port: u16,
    root: String,
    users: Vec<(String, String)>,
    allow_anonymous: bool,
    max_connections: Option<u32>,
    max_connections_per_ip: Option<u32>,
    permissions: Option<String>,
) -> String {
    let host_clone = host.clone();
    println!("收到启动 FTP 服务器的请求: {}:{}", host_clone, port);
    state.start(
        host,
        port,
        root,
        users,
        allow_anonymous,
        max_connections,
        max_connections_per_ip,
        permissions,
    );
    format!("FTP 服务器启动请求已处理: {}", format_server_address(&host_clone, port))
}

fn is_bind_all_host(host: &str) -> bool {
    let host = host.trim();
    host.is_empty() || host == "0.0.0.0" || host == "::" || host == "[::]"
}

fn is_wlan_interface(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("WLAN")
}

fn get_wlan_ipv4_address() -> Option<String> {
    if let Ok(interfaces) = if_addrs::get_if_addrs() {
        for iface in interfaces {
            if !iface.is_oper_up() || iface.is_loopback() || !is_wlan_interface(&iface.name) {
                continue;
            }
            if let if_addrs::IfAddr::V4(v4) = iface.addr {
                return Some(v4.ip.to_string());
            }
        }
    }
    None
}

fn format_server_address(host: &str, port: u16) -> String {
    let display_host = if is_bind_all_host(host) {
        get_wlan_ipv4_address().unwrap_or_else(|| "127.0.0.1".to_string())
    } else {
        host.to_string()
    };
    format!("{display_host}:{port}")
}

#[tauri::command]
fn get_wlan_ipv4_address_cmd() -> Option<String> {
    get_wlan_ipv4_address()
}

#[tauri::command]
fn stop_ftp_server(state: tauri::State<'_, FtpHandle>) -> String {
    state.stop();
    "FTP 服务器停止命令已执行".to_string()
}

#[tauri::command]
fn get_ftp_status(state: tauri::State<'_, FtpHandle>) -> bool {
    let running_guard = state.is_running.lock().unwrap();
    *running_guard
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            start_ftp_server,
            stop_ftp_server,
            get_ftp_status,
            get_wlan_ipv4_address_cmd
        ])
        .manage(FtpHandle::new())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
