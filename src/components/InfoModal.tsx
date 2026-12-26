import { useEffect } from 'react';
import { X } from 'lucide-react';

export type InfoModalKind = 'license' | 'privacy' | 'shortcuts';

interface InfoModalProps {
  kind: InfoModalKind;
  onClose: () => void;
}

const MIT_TEXT = `MIT License

Copyright (c) 2026 Suhoiyis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const SHORTCUTS: { keys: string; desc: string }[] = [
  { keys: 'Ctrl + K / Ctrl + Shift + P', desc: '打开命令与快速搜索面板' },
  { keys: 'Ctrl + 1 ~ 4', desc: '切换 实例 / 资产 / 会话 / 设置 页面' },
  { keys: 'Ctrl + B', desc: '展开或收起左侧导航栏' },
  { keys: 'Ctrl + ,', desc: '打开设置与备份' },
  { keys: 'F5', desc: '重新扫描实例、WSL 与资产状态' },
  { keys: 'Esc', desc: '关闭当前弹窗、菜单或搜索面板' },
];

export function InfoModal({ kind, onClose }: InfoModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const title =
    kind === 'license'
      ? '开源许可证与致谢'
      : kind === 'privacy'
        ? '本地隐私说明'
        : '快捷键与使用提示';

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="info-modal-title" onClick={onClose}>
      <div className="modal-panel" style={{ width: 'min(540px, 100%)', maxWidth: 'none', maxHeight: '82vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="info-modal-title">{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto', flex: 1 }}>
          {kind === 'license' && (
            <>
              <pre className="license-pre">{MIT_TEXT}</pre>
              <div className="info-card">
                <div className="pref-name">第三方资源致谢</div>
                <div className="pref-sub">
                  Linux 发行版任务栏角标图标光栅化自 Simple Icons（CC0 1.0 Universal 公共领域协议）。
                  详见仓库内 <code>src-tauri/assets/distro-badges/ATTRIBUTION.txt</code>。
                </div>
              </div>
            </>
          )}

          {kind === 'privacy' && (
            <div className="info-list">
              <div className="info-card">
                <div className="pref-name">纯本地运行，零遥测上报</div>
                <div className="pref-sub">
                  本程序不会收集、上传或跟踪任何账户信息、对话内容或使用统计，也没有内置自动联网请求；仅在你主动点击文档或报告问题链接时调用系统浏览器。
                </div>
              </div>
              <div className="info-card">
                <div className="pref-name">会话中心严格只读</div>
                <div className="pref-sub">
                  读取各环境 <code>conversation_summaries.db</code> 时使用离线快照副本，不持有数据库文件锁，绝不改写原会话数据。
                </div>
              </div>
              <div className="info-card">
                <div className="pref-name">本地数据存储位置</div>
                <div className="pref-sub">
                  配置与总库默认保存在 <code>%APPDATA%\AgyEnvManager</code>，无损停用的资产仅移入同级 <code>.skills-disabled</code> / <code>.rules-disabled</code> 目录，随时可恢复。
                </div>
              </div>
            </div>
          )}

          {kind === 'shortcuts' && (
            <>
              <div className="list">
                {SHORTCUTS.map((s) => (
                  <div key={s.keys} className="list-item">
                    <div className="shortcut-row">
                      <span>{s.desc}</span>
                      <kbd className="menu-kbd">{s.keys}</kbd>
                    </div>
                  </div>
                ))}
              </div>
              <div className="info-card">
                <div className="pref-name">实用小贴士</div>
                <ul className="confirm-details" style={{ background: 'transparent', padding: '6px 0 0 18px' }}>
                  <li>左键单击系统托盘图标可快速切换主窗口显示或隐藏；右键菜单可一键前置或启动各实例。</li>
                  <li>Windows 11 默认可能将新托盘图标收起在右下角「^」溢出区，可拖动到任务栏固定显示。</li>
                  <li>双击顶栏空白处可最大化 / 还原窗口；关闭行为可随时在「设置与备份 → 管理器」调整。</li>
                  <li>在「进程资源管理器」中点击任意一行可展开查看 WebView2 与 Electron 子进程明细。</li>
                </ul>
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
