import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { homeDir } from '@tauri-apps/api/path';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from './components/ui/input-group';
import { Label } from './components/ui/label';
import { Checkbox } from './components/ui/checkbox';
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card';
import { ScrollArea } from './components/ui/scroll-area';

import './index.css';

let hasInitialized = false;

function App() {
  // 服务器配置状态
  const [host, setHost] = useState('0.0.0.0');
  const [port, setPort] = useState('21');
  const [rootDir, setRootDir] = useState('');
  const [username, setUsername] = useState('user');
  const [password, setPassword] = useState('123456');
  const [showPassword, setShowPassword] = useState(false);
  const [permissions, setPermissions] = useState('elradfmw');
  const [maxConnections, setMaxConnections] = useState('256');
  const [maxConnectionsPerIp, setMaxConnectionsPerIp] = useState('10');
  const [allowAnonymous, setAllowAnonymous] = useState(false);

  // 状态和日志
  const [serverStatus, setServerStatus] = useState('');
  const [operationLog, setOperationLog] = useState('');
  const [isRunning, setIsRunning] = useState(false);

  // 日志滚动引用
  const logScrollRef = useRef<HTMLDivElement>(null);

  const addLog = (message: string) => {
    const timestamp = new Date().toLocaleTimeString();
    const logEntry = `[${timestamp}] ${message}`;
    setOperationLog((prev) => prev + logEntry + '\n');
  };

  const isBindAllHost = (value: string) => {
    const trimmed = value.trim();
    return !trimmed || trimmed === '0.0.0.0' || trimmed === '::' || trimmed === '[::]';
  };

  const getLogServerAddress = async (hostValue: string, portValue: string) => {
    if (!isBindAllHost(hostValue)) {
      return `${hostValue}:${portValue}`;
    }

    const wlanIp = await invoke<string | null>('get_wlan_ipv4_address_cmd');
    const displayHost = wlanIp ?? '127.0.0.1';
    return `${displayHost}:${portValue}`;
  };

  // 自动滚动到日志底部
  const scrollToBottom = () => {
    // 使用 setTimeout 确保 DOM 更新后再滚动
    setTimeout(() => {
      if (logScrollRef.current) {
        const viewport = logScrollRef.current.querySelector('[data-slot="scroll-area-viewport"]');
        if (viewport) {
          viewport.scrollTop = viewport.scrollHeight;
        }
      }
    }, 10);
  };

  // 应用初始化（合并为单次执行，避免 Strict Mode 下重复日志）
  useEffect(() => {
    if (hasInitialized) return;
    hasInitialized = true;

    addLog('FTP服务器管理工具已启动');
    checkServerStatus();

    (async () => {
      try {
        const home = await homeDir();
        if (home) {
          setRootDir(home);
          addLog(`已设置默认根目录为用户目录: ${home}`);
        } else {
          setRootDir('./');
          addLog('无法获取用户目录，已使用当前目录');
        }
      } catch {
        setRootDir('./');
        addLog('无法获取用户目录，已使用当前目录');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 当操作日志更新时自动滚动
  useEffect(() => {
    scrollToBottom();
  }, [operationLog]);

  const selectDirectory = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: '选择FTP服务器根目录',
        defaultPath: rootDir || undefined,
      });

      if (selected && typeof selected === 'string') {
        setRootDir(selected);
        addLog(`已选择目录: ${selected}`);
      } else if (selected === null) {
        addLog('用户取消了目录选择');
      }
    } catch (error) {
      console.error('选择目录失败:', error);
      addLog(`选择目录失败: ${error}`);
    }
  };

  const clearLog = () => {
    setOperationLog('');
    addLog('日志已清空');
  };

  const startServer = async () => {
    try {
      setServerStatus('正在启动服务器...');
      addLog('正在启动FTP服务器...');

      const result = await invoke('start_ftp_server', {
        host: host,
        port: parseInt(port),
        root: rootDir,
        users: [[username, password]],
        allowAnonymous: allowAnonymous,
        maxConnections: parseInt(maxConnections),
        maxConnectionsPerIp: parseInt(maxConnectionsPerIp),
        permissions: permissions,
      });

      setIsRunning(true);
      setServerStatus('服务器运行中');
      const logAddress = await getLogServerAddress(host, port);
      addLog(`FTP服务器已启动在 ${logAddress}`);
      console.log('FTP 服务器启动结果:', result);
    } catch (error) {
      console.error('启动 FTP 服务器失败:', error);
      setServerStatus('启动失败');
      addLog(`启动失败: ${error}`);
    }
  };

  const stopServer = async () => {
    try {
      setServerStatus('正在停止服务器...');
      addLog('正在停止FTP服务器...');

      const result = await invoke('stop_ftp_server');
      addLog(result as string);

      // 等待一段时间后检查状态
      setTimeout(async () => {
        const status = await invoke('get_ftp_status');
        setIsRunning(status as boolean);
        if (!(status as boolean)) {
          setServerStatus('服务器已停止');
          addLog('FTP服务器已完全停止');
        }
      }, 2000);
    } catch (error) {
      console.error('停止 FTP 服务器失败:', error);
      addLog(`停止失败: ${error}`);
    }
  };

  const restartServer = async () => {
    await stopServer();
    setTimeout(() => startServer(), 3000);
  };

  const checkServerStatus = async () => {
    try {
      const status = await invoke('get_ftp_status');
      setIsRunning(status as boolean);
      if (status as boolean) {
        setServerStatus('服务器运行中');
      } else {
        setServerStatus('服务器已停止');
      }
    } catch (error) {
      console.error('检查服务器状态失败:', error);
    }
  };

  // 定期检查服务器状态
  useEffect(() => {
    const interval = setInterval(checkServerStatus, 5000); // 每5秒检查一次
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="min-h-screen bg-gray-50 p-4">
      <div className="max-w-4xl mx-auto space-y-4">
        {/* 标题栏 */}
        <div className="flex items-center gap-2 mb-6">
          <img src="/ftp.svg" alt="FTP Logo" className="w-6 h-6" />
          <h1 className="text-xl font-semibold text-gray-800">FTP服务器管理工具</h1>
        </div>

        {/* 服务器配置 */}
        <Card>
          <CardHeader>
            <CardTitle>服务器配置</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {/* 第一行：主机地址和端口 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="host">主机地址:</Label>
                <Input
                  id="host"
                  value={host}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setHost(e.target.value)}
                  placeholder="0.0.0.0"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="port">端口:</Label>
                <Input
                  id="port"
                  value={port}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPort(e.target.value)}
                  placeholder="21"
                />
              </div>
            </div>

            {/* 第二行：根目录 */}
            <div className="space-y-2">
              <Label htmlFor="rootDir">根目录:</Label>
              <div className="flex gap-2">
                <Input
                  id="rootDir"
                  value={rootDir}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRootDir(e.target.value)}
                  placeholder="选择或输入FTP服务器根目录路径"
                  className="flex-1"
                  title={rootDir}
                />
                <Button onClick={selectDirectory} variant="outline" type="button">
                  浏览
                </Button>
              </div>
              {rootDir && (
                <p className="text-xs text-gray-500 truncate" title={rootDir}>
                  当前路径: {rootDir}
                </p>
              )}
            </div>

            {/* 第三行：用户名和密码 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="username">用户名:</Label>
                <Input
                  id="username"
                  value={username}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUsername(e.target.value)}
                  placeholder="user"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">密码:</Label>
                <InputGroup>
                  <InputGroupInput
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
                    placeholder="******"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      size="icon-xs"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((prev) => !prev)}
                    >
                      {showPassword ? <EyeOff /> : <Eye />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </div>
            </div>

            {/* 第四行：权限和匿名访问 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="permissions">权限:</Label>
                <Input
                  id="permissions"
                  value={permissions}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPermissions(e.target.value)}
                  placeholder="elradfmw"
                />
              </div>
              <div className="flex items-center space-x-2 pt-6">
                <Checkbox
                  id="anonymous"
                  checked={allowAnonymous}
                  onCheckedChange={(checked: boolean) => setAllowAnonymous(checked)}
                />
                <Label htmlFor="anonymous">允许匿名访问</Label>
              </div>
            </div>

            {/* 第五行：连接数限制 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="maxConnections">最大连接数:</Label>
                <Input
                  id="maxConnections"
                  value={maxConnections}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setMaxConnections(e.target.value)}
                  placeholder="256"
                  disabled
                  title="该配置暂未生效，后续版本实现"
                />
                <p className="text-xs text-gray-400">该配置暂未生效，后续版本实现</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="maxConnectionsPerIp">每IP最大连接:</Label>
                <Input
                  id="maxConnectionsPerIp"
                  value={maxConnectionsPerIp}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setMaxConnectionsPerIp(e.target.value)}
                  placeholder="10"
                  disabled
                  title="该配置暂未生效，后续版本实现"
                />
                <p className="text-xs text-gray-400">该配置暂未生效，后续版本实现</p>
              </div>
            </div>

            {/* 控制按钮 + 右侧服务器状态 */}
            <div className="flex items-center justify-between gap-4 pt-4">
              <div className="flex gap-4">
                <Button onClick={startServer} disabled={isRunning} className="bg-green-600 hover:bg-green-700">
                  启动服务器
                </Button>
                <Button onClick={stopServer} disabled={!isRunning} variant="destructive">
                  停止服务器
                </Button>
                <Button onClick={restartServer} variant="outline">
                  重启服务器
                </Button>
              </div>
              <div className="flex items-center gap-3">
                <div className={`w-3 h-3 rounded-full ${isRunning ? 'bg-green-500' : 'bg-red-500'}`}></div>
                <span className="text-sm text-gray-700">{isRunning ? '运行中' : '已停止'}</span>
                {serverStatus && (
                  <span className="text-xs text-gray-500 max-w-[240px] truncate" title={serverStatus}>
                    {serverStatus}
                  </span>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 服务器状态卡片已移除，状态展示已集成到控制按钮行 */}

        {/* 操作日志 */}
        <Card>
          <CardHeader>
            <div className="flex flex-row items-center justify-between">
              <CardTitle>操作日志</CardTitle>
              <Button onClick={clearLog} variant="outline" size="sm">
                清空日志
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <ScrollArea ref={logScrollRef} className="h-[200px] w-full rounded-md border border-gray-300 bg-gray-50">
              <div className="p-3 space-y-1">
                {operationLog ? (
                  <>
                    {operationLog
                      .split('\n')
                      .filter((line) => line.trim())
                      .map((line, index) => {
                        const isError = line.includes('失败') || line.includes('错误') || line.includes('Error');
                        const isSuccess = line.includes('成功') || line.includes('启动') || line.includes('已启动');
                        const isWarning = line.includes('警告') || line.includes('注意');

                        let textColor = 'text-gray-800';
                        if (isError) textColor = 'text-red-600';
                        else if (isSuccess) textColor = 'text-green-600';
                        else if (isWarning) textColor = 'text-yellow-600';

                        return (
                          <div key={index} className={`font-mono text-sm ${textColor}`}>
                            {line}
                          </div>
                        );
                      })}
                  </>
                ) : (
                  <p className="text-gray-500 text-sm">操作日志将显示在这里...</p>
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default App;
