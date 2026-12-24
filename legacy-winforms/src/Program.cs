using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AgyEnvManager
{
    internal sealed class ProfileItem
    {
        public string Id { get; set; }
        public string Name { get; set; }
        public string Distro { get; set; }
        public string UserDataDir { get; set; }
        public string HomeDir { get; set; }
        public bool IsolateHome { get; set; }
        public bool IsolateUserProfile { get; set; }
        public string IconPath { get; set; }
        public string CreatedAt { get; set; }

        public ProfileItem()
        {
            Id = Guid.NewGuid().ToString("N").Substring(0, 8);
            Name = "";
            Distro = "";
            UserDataDir = "";
            HomeDir = "";
            IsolateHome = true;
            IsolateUserProfile = false;
            IconPath = "";
            CreatedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
        }

        public ProfileItem Clone()
        {
            ProfileItem copy = new ProfileItem();
            copy.Id = Id;
            copy.Name = Name;
            copy.Distro = Distro;
            copy.UserDataDir = UserDataDir;
            copy.HomeDir = HomeDir;
            copy.IsolateHome = IsolateHome;
            copy.IsolateUserProfile = IsolateUserProfile;
            copy.IconPath = IconPath;
            copy.CreatedAt = CreatedAt;
            return copy;
        }
    }

    internal sealed class RunningInstance
    {
        public int Pid { get; set; }
        public string UserDataDir { get; set; }
        public string Distro { get; set; }
        public string StateDistro { get; set; }
        public string CdpPort { get; set; }
        public string StartTime { get; set; }
        public string CommandLine { get; set; }
    }

    internal sealed class AppConfig
    {
        public string AntigravityExe { get; set; }
        public string ProfilesRoot { get; set; }
        public List<ProfileItem> Profiles { get; set; }

        public AppConfig()
        {
            AntigravityExe = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"Programs\antigravity\Antigravity.exe"
            );
            ProfilesRoot = @"D:\AGY-Profiles";
            Profiles = new List<ProfileItem>();
        }
    }

    internal sealed class PluginInfo
    {
        public string Name { get; set; }
        public string Version { get; set; }
        public string SourcePath { get; set; }
        public bool InstalledInTarget { get; set; }
        public bool Enabled { get; set; }
    }

    internal static class SystemProbe
    {
        public static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer();

        public static string GetDefaultUserDataDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "Antigravity"
            );
        }

        public static string GetDefaultHomeDir()
        {
            return Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        }

        public static List<string> GetWslDistros()
        {
            List<string> result = new List<string>();
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "wsl.exe";
                psi.Arguments = "-l -q";
                psi.UseShellExecute = false;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.CreateNoWindow = true;
                psi.StandardOutputEncoding = Encoding.Unicode;
                psi.StandardErrorEncoding = Encoding.Unicode;

                using (Process p = Process.Start(psi))
                {
                    if (p == null) return result;
                    string output = p.StandardOutput.ReadToEnd();
                    string error = p.StandardError.ReadToEnd();
                    bool exited = p.WaitForExit(5000);
                    if (!exited)
                    {
                        try { p.Kill(); } catch { }
                        return result;
                    }
                    if (p.ExitCode != 0)
                    {
                        return result;
                    }
                    string[] lines = output.Split(new char[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                    for (int i = 0; i < lines.Length; i++)
                    {
                        string name = lines[i].Replace("\0", "").Trim();
                        if (name.Length == 0) continue;
                        if (string.Equals(name, "docker-desktop", StringComparison.OrdinalIgnoreCase)) continue;
                        if (name.IndexOf("Wsl/", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                        if (name.IndexOf(':') >= 0) continue;
                        if (!result.Contains(name))
                        {
                            result.Add(name);
                        }
                    }
                }
            }
            catch
            {
            }
            return result;
        }

        public static List<RunningInstance> GetRunningInstances()
        {
            List<RunningInstance> list = new List<RunningInstance>();
            string defaultUd = GetDefaultUserDataDir();
            try
            {
                using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                    "SELECT ProcessId, CommandLine, CreationDate FROM Win32_Process WHERE Name='Antigravity.exe'"))
                {
                    foreach (ManagementObject mo in searcher.Get())
                    {
                        string cmd = mo["CommandLine"] == null ? "" : mo["CommandLine"].ToString();
                        if (cmd.Length == 0 || cmd.IndexOf("--type=", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            continue;
                        }

                        int pid = Convert.ToInt32(mo["ProcessId"]);
                        string ud = ExtractArg(cmd, "--user-data-dir");
                        if (ud.Length == 0) ud = defaultUd;

                        string distroArg = ExtractArg(cmd, "--wsl-distro");
                        bool hasDistroFlag = cmd.IndexOf("--wsl-distro=", StringComparison.OrdinalIgnoreCase) >= 0;
                        string stateDistro = ReadWslStateDistro(ud);
                        string effectiveDistro = hasDistroFlag ? distroArg : stateDistro;

                        string startTime = "";
                        try
                        {
                            if (mo["CreationDate"] != null)
                            {
                                DateTime dt = ManagementDateTimeConverter.ToDateTime(mo["CreationDate"].ToString());
                                startTime = dt.ToString("yyyy-MM-dd HH:mm:ss");
                            }
                        }
                        catch
                        {
                        }

                        RunningInstance inst = new RunningInstance();
                        inst.Pid = pid;
                        inst.UserDataDir = ud;
                        inst.Distro = effectiveDistro;
                        inst.StateDistro = stateDistro;
                        inst.CdpPort = ReadCdpPort(ud);
                        inst.StartTime = startTime;
                        inst.CommandLine = cmd;
                        list.Add(inst);
                    }
                }
            }
            catch
            {
            }
            return list;
        }

        private static string ExtractArg(string cmd, string key)
        {
            Match m1 = Regex.Match(cmd, Regex.Escape(key) + "=\"([^\"]*)\"", RegexOptions.IgnoreCase);
            if (m1.Success) return m1.Groups[1].Value;
            Match m2 = Regex.Match(cmd, Regex.Escape(key) + "=([^\\s\"]*)", RegexOptions.IgnoreCase);
            if (m2.Success) return m2.Groups[1].Value;
            return "";
        }

        public static string ReadWslStateDistro(string userDataDir)
        {
            try
            {
                string path = Path.Combine(userDataDir, "wsl_state.json");
                if (!File.Exists(path)) return "";
                string raw = File.ReadAllText(path, Encoding.UTF8);
                Dictionary<string, object> dict = Serializer.Deserialize<Dictionary<string, object>>(raw);
                if (dict != null && dict.ContainsKey("distro") && dict["distro"] != null)
                {
                    return dict["distro"].ToString();
                }
            }
            catch
            {
            }
            return "";
        }

        public static string ReadCdpPort(string userDataDir)
        {
            try
            {
                string path = Path.Combine(userDataDir, "DevToolsActivePort");
                if (!File.Exists(path)) return "";
                string[] lines = File.ReadAllLines(path);
                if (lines.Length > 0) return lines[0].Trim();
            }
            catch
            {
            }
            return "";
        }

        public static string NormalizePath(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            try
            {
                return Path.GetFullPath(path).TrimEnd('\\', '/').ToLowerInvariant();
            }
            catch
            {
                return path.Trim().TrimEnd('\\', '/').ToLowerInvariant();
            }
        }

        public static List<PluginInfo> LoadPlugins(string masterHome, string targetHome)
        {
            Dictionary<string, PluginInfo> map = new Dictionary<string, PluginInfo>(StringComparer.OrdinalIgnoreCase);
            string masterPluginsDir = Path.Combine(masterHome, @".gemini\config\plugins");
            string targetPluginsDir = Path.Combine(targetHome, @".gemini\config\plugins");
            Dictionary<string, bool> targetStates = ReadPluginStates(Path.Combine(targetHome, @".gemini\config\config.json"));

            if (Directory.Exists(masterPluginsDir))
            {
                string[] dirs = Directory.GetDirectories(masterPluginsDir);
                for (int i = 0; i < dirs.Length; i++)
                {
                    string name = Path.GetFileName(dirs[i]);
                    PluginInfo info = new PluginInfo();
                    info.Name = name;
                    info.SourcePath = dirs[i];
                    info.Version = ReadPluginVersion(dirs[i]);
                    info.InstalledInTarget = Directory.Exists(Path.Combine(targetPluginsDir, name));
                    info.Enabled = targetStates.ContainsKey(name) ? targetStates[name] : info.InstalledInTarget;
                    map[name] = info;
                }
            }

            if (Directory.Exists(targetPluginsDir))
            {
                string[] dirs = Directory.GetDirectories(targetPluginsDir);
                for (int i = 0; i < dirs.Length; i++)
                {
                    string name = Path.GetFileName(dirs[i]);
                    if (!map.ContainsKey(name))
                    {
                        PluginInfo info = new PluginInfo();
                        info.Name = name;
                        info.SourcePath = dirs[i];
                        info.Version = ReadPluginVersion(dirs[i]);
                        info.InstalledInTarget = true;
                        info.Enabled = targetStates.ContainsKey(name) ? targetStates[name] : true;
                        map[name] = info;
                    }
                }
            }

            List<PluginInfo> list = new List<PluginInfo>(map.Values);
            list.Sort(delegate(PluginInfo a, PluginInfo b)
            {
                return string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
            });
            return list;
        }

        private static string ReadPluginVersion(string pluginDir)
        {
            try
            {
                string pj = Path.Combine(pluginDir, "plugin.json");
                if (!File.Exists(pj)) return "";
                string raw = File.ReadAllText(pj, Encoding.UTF8);
                Dictionary<string, object> dict = Serializer.Deserialize<Dictionary<string, object>>(raw);
                if (dict != null && dict.ContainsKey("version") && dict["version"] != null)
                {
                    return dict["version"].ToString();
                }
            }
            catch
            {
            }
            return "";
        }

        private static Dictionary<string, bool> ReadPluginStates(string configPath)
        {
            Dictionary<string, bool> result = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            try
            {
                if (!File.Exists(configPath)) return result;
                string raw = File.ReadAllText(configPath, Encoding.UTF8);
                Dictionary<string, object> root = Serializer.Deserialize<Dictionary<string, object>>(raw);
                if (root == null || !root.ContainsKey("plugins")) return result;
                Dictionary<string, object> plugins = root["plugins"] as Dictionary<string, object>;
                if (plugins == null) return result;
                foreach (KeyValuePair<string, object> kv in plugins)
                {
                    Dictionary<string, object> entry = kv.Value as Dictionary<string, object>;
                    if (entry != null && entry.ContainsKey("enabled") && entry["enabled"] is bool)
                    {
                        result[kv.Key] = (bool)entry["enabled"];
                    }
                }
            }
            catch
            {
            }
            return result;
        }

        public static void SavePluginStates(string targetHome, string masterHome, List<PluginInfo> items)
        {
            string targetCfgDir = Path.Combine(targetHome, @".gemini\config");
            string targetPluginsDir = Path.Combine(targetCfgDir, "plugins");
            string cfgPath = Path.Combine(targetCfgDir, "config.json");
            Directory.CreateDirectory(targetPluginsDir);

            Dictionary<string, object> root = null;
            if (File.Exists(cfgPath))
            {
                try
                {
                    string raw = File.ReadAllText(cfgPath, Encoding.UTF8);
                    root = Serializer.Deserialize<Dictionary<string, object>>(raw);
                }
                catch
                {
                }
            }
            if (root == null) root = new Dictionary<string, object>();

            Dictionary<string, object> pluginsNode = null;
            if (root.ContainsKey("plugins"))
            {
                pluginsNode = root["plugins"] as Dictionary<string, object>;
            }
            if (pluginsNode == null)
            {
                pluginsNode = new Dictionary<string, object>();
                root["plugins"] = pluginsNode;
            }

            bool isSameHome = NormalizePath(targetHome) == NormalizePath(masterHome);
            for (int i = 0; i < items.Count; i++)
            {
                PluginInfo p = items[i];
                if (p.Enabled && !isSameHome && !p.InstalledInTarget && Directory.Exists(p.SourcePath))
                {
                    string dest = Path.Combine(targetPluginsDir, p.Name);
                    if (!Directory.Exists(dest))
                    {
                        CopyDirectory(p.SourcePath, dest);
                    }
                }

                Dictionary<string, object> entry = null;
                if (pluginsNode.ContainsKey(p.Name))
                {
                    entry = pluginsNode[p.Name] as Dictionary<string, object>;
                }
                if (entry == null)
                {
                    entry = new Dictionary<string, object>();
                    pluginsNode[p.Name] = entry;
                }
                entry["enabled"] = p.Enabled;
            }

            File.WriteAllText(cfgPath, Serializer.Serialize(root), Utf8NoBom);
        }

        private static void CopyDirectory(string sourceDir, string destDir)
        {
            Directory.CreateDirectory(destDir);
            string[] files = Directory.GetFiles(sourceDir);
            for (int i = 0; i < files.Length; i++)
            {
                string destFile = Path.Combine(destDir, Path.GetFileName(files[i]));
                File.Copy(files[i], destFile, true);
            }
            string[] dirs = Directory.GetDirectories(sourceDir);
            for (int i = 0; i < dirs.Length; i++)
            {
                string destSub = Path.Combine(destDir, Path.GetFileName(dirs[i]));
                CopyDirectory(dirs[i], destSub);
            }
        }
    }

    internal sealed class ProfileDialog : Form
    {
        private TextBox txtName;
        private ComboBox cboDistro;
        private TextBox txtUserDataDir;
        private TextBox txtHomeDir;
        private CheckBox chkIsolateHome;
        private CheckBox chkIsolateUserProfile;
        private TextBox txtIconPath;

        public ProfileItem Result { get; private set; }

        public ProfileDialog(ProfileItem existing, List<string> wslDistros, string profilesRoot)
        {
            bool isEdit = existing != null;
            Result = isEdit ? existing.Clone() : new ProfileItem();

            Text = isEdit ? "编辑实例配置" : "新建实例配置";
            Width = 540;
            Height = 365;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            Font = new Font("Microsoft YaHei UI", 9f);

            int y = 20;
            AddLabel("名称：", 20, y);
            txtName = new TextBox();
            txtName.SetBounds(130, y - 3, 370, 24);
            txtName.Text = Result.Name;
            Controls.Add(txtName);

            y += 38;
            AddLabel("绑定环境：", 20, y);
            cboDistro = new ComboBox();
            cboDistro.DropDownStyle = ComboBoxStyle.DropDownList;
            cboDistro.SetBounds(130, y - 3, 370, 24);
            cboDistro.Items.Add("(本地 Windows)");
            for (int i = 0; i < wslDistros.Count; i++)
            {
                cboDistro.Items.Add(wslDistros[i]);
            }
            if (string.IsNullOrEmpty(Result.Distro))
            {
                cboDistro.SelectedIndex = 0;
            }
            else
            {
                int idx = cboDistro.Items.IndexOf(Result.Distro);
                if (idx >= 0) cboDistro.SelectedIndex = idx;
                else
                {
                    cboDistro.Items.Add(Result.Distro);
                    cboDistro.SelectedIndex = cboDistro.Items.Count - 1;
                }
            }
            Controls.Add(cboDistro);

            y += 38;
            AddLabel("User Data 目录：", 20, y);
            txtUserDataDir = new TextBox();
            txtUserDataDir.SetBounds(130, y - 3, 300, 24);
            if (isEdit)
            {
                txtUserDataDir.Text = Result.UserDataDir;
            }
            else
            {
                string slug = "Profile-" + DateTime.Now.ToString("HHmmss");
                txtUserDataDir.Text = Path.Combine(profilesRoot, slug);
            }
            Controls.Add(txtUserDataDir);
            Button btnBrowseUd = new Button();
            btnBrowseUd.Text = "浏览";
            btnBrowseUd.SetBounds(438, y - 4, 62, 26);
            btnBrowseUd.Click += delegate { BrowseFolder(txtUserDataDir); };
            Controls.Add(btnBrowseUd);

            y += 38;
            AddLabel("隔离 Home 目录：", 20, y);
            txtHomeDir = new TextBox();
            txtHomeDir.SetBounds(130, y - 3, 300, 24);
            txtHomeDir.Text = isEdit ? Result.HomeDir : Path.Combine(txtUserDataDir.Text, "Home");
            Controls.Add(txtHomeDir);
            Button btnBrowseHome = new Button();
            btnBrowseHome.Text = "浏览";
            btnBrowseHome.SetBounds(438, y - 4, 62, 26);
            btnBrowseHome.Click += delegate { BrowseFolder(txtHomeDir); };
            Controls.Add(btnBrowseHome);

            y += 34;
            chkIsolateHome = new CheckBox();
            chkIsolateHome.Text = "隔离 HOME 环境变量（按实例独立 plugins / config.json）";
            chkIsolateHome.SetBounds(130, y, 370, 22);
            chkIsolateHome.Checked = isEdit ? Result.IsolateHome : true;
            Controls.Add(chkIsolateHome);

            y += 26;
            chkIsolateUserProfile = new CheckBox();
            chkIsolateUserProfile.Text = "同时隔离 USERPROFILE（谨慎：会影响 Windows 终端用户目录）";
            chkIsolateUserProfile.SetBounds(130, y, 385, 22);
            chkIsolateUserProfile.Checked = isEdit ? Result.IsolateUserProfile : false;
            Controls.Add(chkIsolateUserProfile);

            y += 36;
            AddLabel("自定义图标：", 20, y);
            txtIconPath = new TextBox();
            txtIconPath.SetBounds(130, y - 3, 300, 24);
            txtIconPath.Text = Result.IconPath;
            Controls.Add(txtIconPath);
            Button btnIcon = new Button();
            btnIcon.Text = "选择";
            btnIcon.SetBounds(438, y - 4, 62, 26);
            btnIcon.Click += delegate
            {
                using (OpenFileDialog ofd = new OpenFileDialog())
                {
                    ofd.Filter = "图标文件 (*.ico;*.png)|*.ico;*.png|所有文件 (*.*)|*.*";
                    if (ofd.ShowDialog(this) == DialogResult.OK)
                    {
                        txtIconPath.Text = ofd.FileName;
                    }
                }
            };
            Controls.Add(btnIcon);

            y += 46;
            Button btnOk = new Button();
            btnOk.Text = "保存";
            btnOk.SetBounds(324, y, 84, 30);
            btnOk.Click += OnSave;
            Controls.Add(btnOk);

            Button btnCancel = new Button();
            btnCancel.Text = "取消";
            btnCancel.SetBounds(416, y, 84, 30);
            btnCancel.DialogResult = DialogResult.Cancel;
            Controls.Add(btnCancel);

            AcceptButton = btnOk;
            CancelButton = btnCancel;
        }

        private void AddLabel(string text, int x, int y)
        {
            Label lbl = new Label();
            lbl.Text = text;
            lbl.AutoSize = true;
            lbl.Location = new Point(x, y);
            Controls.Add(lbl);
        }

        private void BrowseFolder(TextBox target)
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                fbd.SelectedPath = target.Text;
                if (fbd.ShowDialog(this) == DialogResult.OK)
                {
                    target.Text = fbd.SelectedPath;
                }
            }
        }

        private void OnSave(object sender, EventArgs e)
        {
            string name = txtName.Text.Trim();
            string ud = txtUserDataDir.Text.Trim();
            if (name.Length == 0)
            {
                MessageBox.Show(this, "请填写实例名称。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (ud.Length == 0)
            {
                MessageBox.Show(this, "请填写 User Data 目录。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            Result.Name = name;
            Result.Distro = cboDistro.SelectedIndex <= 0 ? "" : cboDistro.SelectedItem.ToString();
            Result.UserDataDir = ud;
            Result.HomeDir = txtHomeDir.Text.Trim();
            Result.IsolateHome = chkIsolateHome.Checked;
            Result.IsolateUserProfile = chkIsolateUserProfile.Checked;
            Result.IconPath = txtIconPath.Text.Trim();

            DialogResult = DialogResult.OK;
            Close();
        }
    }

    internal sealed class PluginDialog : Form
    {
        private CheckedListBox listBox;
        private List<PluginInfo> plugins;
        private string masterHome;
        private string targetHome;

        public PluginDialog(ProfileItem profile)
        {
            masterHome = SystemProbe.GetDefaultHomeDir();
            targetHome = (profile.IsolateHome && !string.IsNullOrEmpty(profile.HomeDir))
                ? profile.HomeDir
                : masterHome;

            Text = "插件开关 — " + profile.Name;
            Width = 460;
            Height = 420;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            Font = new Font("Microsoft YaHei UI", 9f);

            Label lbl = new Label();
            lbl.Text = profile.IsolateHome
                ? ("目标配置：" + targetHome + "\\.gemini\\config\\config.json\n勾选未安装的插件时，将自动从原版克隆到该实例 Home。")
                : "警告：当前未启用隔离 HOME，修改会同步影响所有共享 HOME 的实例！";
            lbl.SetBounds(16, 12, 415, 38);
            Controls.Add(lbl);

            listBox = new CheckedListBox();
            listBox.CheckOnClick = true;
            listBox.SetBounds(16, 56, 412, 270);
            Controls.Add(listBox);

            plugins = SystemProbe.LoadPlugins(masterHome, targetHome);
            for (int i = 0; i < plugins.Count; i++)
            {
                PluginInfo p = plugins[i];
                string tag = p.InstalledInTarget ? "" : " [未克隆]";
                string ver = p.Version.Length > 0 ? (" v" + p.Version) : "";
                listBox.Items.Add(p.Name + ver + tag, p.Enabled);
            }

            Button btnSave = new Button();
            btnSave.Text = "保存并应用";
            btnSave.SetBounds(244, 338, 96, 30);
            btnSave.Click += OnSave;
            Controls.Add(btnSave);

            Button btnCancel = new Button();
            btnCancel.Text = "取消";
            btnCancel.SetBounds(348, 338, 80, 30);
            btnCancel.DialogResult = DialogResult.Cancel;
            Controls.Add(btnCancel);
        }

        private void OnSave(object sender, EventArgs e)
        {
            for (int i = 0; i < plugins.Count; i++)
            {
                plugins[i].Enabled = listBox.GetItemChecked(i);
            }
            try
            {
                SystemProbe.SavePluginStates(targetHome, masterHome, plugins);
                MessageBox.Show(this, "插件配置已保存。若该实例正在运行，重启实例后生效。", "完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                DialogResult = DialogResult.OK;
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "保存失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    internal sealed class MainForm : Form
    {
        private readonly string configPath;
        private readonly JavaScriptSerializer serializer = new JavaScriptSerializer();
        private AppConfig config;
        private List<string> wslDistros = new List<string>();
        private List<RunningInstance> runningInstances = new List<RunningInstance>();

        private ListView lvProfiles;
        private ListView lvUnmanaged;
        private Label lblStatus;
        private NotifyIcon trayIcon;
        private ContextMenuStrip trayMenu;
        private bool allowExit = false;

        public MainForm()
        {
            string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
            configPath = Path.Combine(exeDir, "profiles.json");
            config = LoadConfig();

            Text = "Antigravity WSL 环境管理器";
            Width = 900;
            Height = 560;
            MinimumSize = new Size(760, 440);
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Microsoft YaHei UI", 9f);

            BuildUi();
            BuildTray();
            RefreshAll();
        }

        private void BuildUi()
        {
            Panel topBar = new Panel();
            topBar.Dock = DockStyle.Top;
            topBar.Height = 46;
            Controls.Add(topBar);

            int x = 12;
            x = AddTopButton(topBar, "新建实例", x, OnNewProfile);
            x = AddTopButton(topBar, "启动", x, OnLaunchSelected);
            x = AddTopButton(topBar, "停止", x, OnStopSelected);
            x = AddTopButton(topBar, "编辑", x, OnEditSelected);
            x = AddTopButton(topBar, "插件开关", x, OnPluginsSelected);
            x = AddTopButton(topBar, "删除", x, OnDeleteSelected);
            x = AddTopButton(topBar, "刷新", x, delegate { RefreshAll(); });
            x = AddTopButton(topBar, "导出", x, OnExportConfig);
            x = AddTopButton(topBar, "导入", x, OnImportConfig);
            AddTopButton(topBar, "退出接管", x, OnExitManager);

            SplitContainer split = new SplitContainer();
            split.Dock = DockStyle.Fill;
            split.Orientation = Orientation.Horizontal;
            split.SplitterDistance = 290;
            Controls.Add(split);
            split.BringToFront();

            GroupBox grpManaged = new GroupBox();
            grpManaged.Text = "已纳管实例";
            grpManaged.Dock = DockStyle.Fill;
            split.Panel1.Controls.Add(grpManaged);

            lvProfiles = new ListView();
            lvProfiles.Dock = DockStyle.Fill;
            lvProfiles.View = View.Details;
            lvProfiles.FullRowSelect = true;
            lvProfiles.GridLines = true;
            lvProfiles.Columns.Add("名称", 150);
            lvProfiles.Columns.Add("状态", 75);
            lvProfiles.Columns.Add("环境", 110);
            lvProfiles.Columns.Add("PID", 65);
            lvProfiles.Columns.Add("CDP端口", 75);
            lvProfiles.Columns.Add("隔离", 95);
            lvProfiles.Columns.Add("User Data 目录", 280);
            lvProfiles.DoubleClick += OnLaunchSelected;
            grpManaged.Controls.Add(lvProfiles);

            GroupBox grpUnmanaged = new GroupBox();
            grpUnmanaged.Text = "发现的未纳管运行实例（选中后点击右侧“一键纳管”）";
            grpUnmanaged.Dock = DockStyle.Fill;
            split.Panel2.Controls.Add(grpUnmanaged);

            Panel unmanagedBtns = new Panel();
            unmanagedBtns.Dock = DockStyle.Right;
            unmanagedBtns.Width = 110;
            grpUnmanaged.Controls.Add(unmanagedBtns);

            Button btnAdopt = new Button();
            btnAdopt.Text = "一键纳管";
            btnAdopt.SetBounds(12, 16, 86, 30);
            btnAdopt.Click += OnAdoptSelected;
            unmanagedBtns.Controls.Add(btnAdopt);

            lvUnmanaged = new ListView();
            lvUnmanaged.Dock = DockStyle.Fill;
            lvUnmanaged.View = View.Details;
            lvUnmanaged.FullRowSelect = true;
            lvUnmanaged.GridLines = true;
            lvUnmanaged.Columns.Add("PID", 70);
            lvUnmanaged.Columns.Add("当前环境", 115);
            lvUnmanaged.Columns.Add("CDP端口", 75);
            lvUnmanaged.Columns.Add("启动时间", 145);
            lvUnmanaged.Columns.Add("User Data 目录", 340);
            grpUnmanaged.Controls.Add(lvUnmanaged);
            lvUnmanaged.BringToFront();

            lblStatus = new Label();
            lblStatus.Dock = DockStyle.Bottom;
            lblStatus.Height = 24;
            lblStatus.Padding = new Padding(8, 4, 0, 0);
            lblStatus.BackColor = SystemColors.Control;
            Controls.Add(lblStatus);
        }

        private int AddTopButton(Panel parent, string text, int x, EventHandler onClick)
        {
            Button btn = new Button();
            btn.Text = text;
            btn.AutoSize = true;
            btn.MinimumSize = new Size(70, 28);
            btn.Location = new Point(x, 9);
            btn.Click += onClick;
            parent.Controls.Add(btn);
            return x + btn.PreferredSize.Width + 10;
        }

        private void BuildTray()
        {
            trayMenu = new ContextMenuStrip();
            trayIcon = new NotifyIcon();
            trayIcon.Icon = SystemIcons.Application;
            trayIcon.Text = "Antigravity WSL 环境管理器";
            trayIcon.ContextMenuStrip = trayMenu;
            trayIcon.Visible = true;
            trayIcon.DoubleClick += delegate
            {
                Show();
                WindowState = FormWindowState.Normal;
                Activate();
            };
        }

        private void RebuildTrayMenu()
        {
            trayMenu.Items.Clear();
            ToolStripMenuItem openItem = new ToolStripMenuItem("显示主窗口");
            openItem.Click += delegate
            {
                Show();
                WindowState = FormWindowState.Normal;
                Activate();
            };
            trayMenu.Items.Add(openItem);
            trayMenu.Items.Add(new ToolStripSeparator());

            for (int i = 0; i < config.Profiles.Count; i++)
            {
                ProfileItem p = config.Profiles[i];
                ToolStripMenuItem item = new ToolStripMenuItem("启动: " + p.Name + (p.Distro.Length > 0 ? (" [" + p.Distro + "]") : " [Windows]"));
                item.Click += delegate { LaunchProfile(p); };
                trayMenu.Items.Add(item);
            }

            if (config.Profiles.Count > 0)
            {
                trayMenu.Items.Add(new ToolStripSeparator());
            }

            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出接管（不关闭已运行实例）");
            exitItem.Click += OnExitManager;
            trayMenu.Items.Add(exitItem);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!allowExit && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                return;
            }
            if (trayIcon != null)
            {
                trayIcon.Visible = false;
                trayIcon.Dispose();
            }
            base.OnFormClosing(e);
        }

        private void RefreshAll()
        {
            wslDistros = SystemProbe.GetWslDistros();
            runningInstances = SystemProbe.GetRunningInstances();

            Dictionary<string, RunningInstance> byUd = new Dictionary<string, RunningInstance>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < runningInstances.Count; i++)
            {
                string key = SystemProbe.NormalizePath(runningInstances[i].UserDataDir);
                if (!byUd.ContainsKey(key)) byUd[key] = runningInstances[i];
            }

            HashSet<string> managedKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            lvProfiles.BeginUpdate();
            lvProfiles.Items.Clear();
            for (int i = 0; i < config.Profiles.Count; i++)
            {
                ProfileItem p = config.Profiles[i];
                string key = SystemProbe.NormalizePath(p.UserDataDir);
                managedKeys.Add(key);
                RunningInstance ri = byUd.ContainsKey(key) ? byUd[key] : null;

                ListViewItem lvi = new ListViewItem(p.Name);
                lvi.SubItems.Add(ri != null ? "运行中" : "未运行");
                lvi.SubItems.Add(p.Distro.Length > 0 ? p.Distro : "Windows");
                lvi.SubItems.Add(ri != null ? ri.Pid.ToString() : "");
                lvi.SubItems.Add(ri != null ? ri.CdpPort : "");
                string iso = p.IsolateHome ? (p.IsolateUserProfile ? "HOME+UP" : "仅HOME") : "共享";
                lvi.SubItems.Add(iso);
                lvi.SubItems.Add(p.UserDataDir);
                lvi.Tag = p;
                if (ri != null) lvi.ForeColor = Color.FromArgb(0, 110, 40);
                lvProfiles.Items.Add(lvi);
            }
            lvProfiles.EndUpdate();

            lvUnmanaged.BeginUpdate();
            lvUnmanaged.Items.Clear();
            for (int i = 0; i < runningInstances.Count; i++)
            {
                RunningInstance ri = runningInstances[i];
                string key = SystemProbe.NormalizePath(ri.UserDataDir);
                if (managedKeys.Contains(key)) continue;

                ListViewItem lvi = new ListViewItem(ri.Pid.ToString());
                lvi.SubItems.Add(ri.Distro.Length > 0 ? ri.Distro : "Windows");
                lvi.SubItems.Add(ri.CdpPort);
                lvi.SubItems.Add(ri.StartTime);
                lvi.SubItems.Add(ri.UserDataDir);
                lvi.Tag = ri;
                lvUnmanaged.Items.Add(lvi);
            }
            lvUnmanaged.EndUpdate();

            RebuildTrayMenu();
            lblStatus.Text = string.Format(
                "已检测 WSL 环境: {0} | 已纳管: {1} | 运行中进程: {2}",
                wslDistros.Count > 0 ? string.Join(", ", wslDistros.ToArray()) : "无",
                config.Profiles.Count,
                runningInstances.Count
            );
        }

        private ProfileItem GetSelectedProfile()
        {
            if (lvProfiles.SelectedItems.Count == 0) return null;
            return lvProfiles.SelectedItems[0].Tag as ProfileItem;
        }

        private bool HasDirectoryConflict(ProfileItem candidate, string ignoreId)
        {
            string candUd = SystemProbe.NormalizePath(candidate.UserDataDir);
            string candHome = candidate.IsolateHome ? SystemProbe.NormalizePath(candidate.HomeDir) : "";

            for (int i = 0; i < config.Profiles.Count; i++)
            {
                ProfileItem p = config.Profiles[i];
                if (p.Id == ignoreId) continue;
                if (candUd.Length > 0 && candUd == SystemProbe.NormalizePath(p.UserDataDir))
                {
                    MessageBox.Show(this, "User Data 目录与现有实例 \"" + p.Name + "\" 冲突。", "目录重复", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return true;
                }
                if (candHome.Length > 0 && p.IsolateHome && candHome == SystemProbe.NormalizePath(p.HomeDir))
                {
                    MessageBox.Show(this, "隔离 Home 目录与现有实例 \"" + p.Name + "\" 冲突。", "目录重复", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return true;
                }
            }
            return false;
        }

        private void OnNewProfile(object sender, EventArgs e)
        {
            using (ProfileDialog dlg = new ProfileDialog(null, wslDistros, config.ProfilesRoot))
            {
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    if (HasDirectoryConflict(dlg.Result, null)) return;
                    config.Profiles.Add(dlg.Result);
                    SaveConfig();
                    RefreshAll();
                }
            }
        }

        private void OnEditSelected(object sender, EventArgs e)
        {
            ProfileItem p = GetSelectedProfile();
            if (p == null) return;
            using (ProfileDialog dlg = new ProfileDialog(p, wslDistros, config.ProfilesRoot))
            {
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    if (HasDirectoryConflict(dlg.Result, p.Id)) return;
                    int idx = config.Profiles.IndexOf(p);
                    if (idx >= 0)
                    {
                        config.Profiles[idx] = dlg.Result;
                    }
                    SaveConfig();
                    RefreshAll();
                }
            }
        }

        private void OnPluginsSelected(object sender, EventArgs e)
        {
            ProfileItem p = GetSelectedProfile();
            if (p == null) return;
            using (PluginDialog dlg = new PluginDialog(p))
            {
                dlg.ShowDialog(this);
            }
        }

        private void OnDeleteSelected(object sender, EventArgs e)
        {
            ProfileItem p = GetSelectedProfile();
            if (p == null) return;

            string normUd = SystemProbe.NormalizePath(p.UserDataDir);
            string normHome = SystemProbe.NormalizePath(p.HomeDir);
            string normDefaultHome = SystemProbe.NormalizePath(SystemProbe.GetDefaultHomeDir());
            bool hasExternalHome = p.IsolateHome
                && !string.IsNullOrEmpty(normHome)
                && normHome != normUd
                && !normHome.StartsWith(normUd + "\\", StringComparison.OrdinalIgnoreCase)
                && normHome != normDefaultHome;

            string dirDesc = hasExternalHome
                ? ("\n  - " + p.UserDataDir + "\n  - " + p.HomeDir)
                : ("：" + p.UserDataDir);

            DialogResult dr = MessageBox.Show(
                this,
                "是否连同数据目录一起删除？\n\n选择「是」= 删除配置并删除目录" + dirDesc + "\n选择「否」= 仅从管理器移除配置（保留磁盘数据）\n选择「取消」= 放弃操作",
                "删除实例 — " + p.Name,
                MessageBoxButtons.YesNoCancel,
                MessageBoxIcon.Question
            );
            if (dr == DialogResult.Cancel) return;

            config.Profiles.Remove(p);
            SaveConfig();

            if (dr == DialogResult.Yes)
            {
                List<string> errors = new List<string>();
                if (!string.IsNullOrEmpty(p.UserDataDir) && Directory.Exists(p.UserDataDir))
                {
                    try
                    {
                        Directory.Delete(p.UserDataDir, true);
                    }
                    catch (Exception ex)
                    {
                        errors.Add(p.UserDataDir + "：" + ex.Message);
                    }
                }
                if (hasExternalHome && Directory.Exists(p.HomeDir))
                {
                    try
                    {
                        Directory.Delete(p.HomeDir, true);
                    }
                    catch (Exception ex)
                    {
                        errors.Add(p.HomeDir + "：" + ex.Message);
                    }
                }
                if (errors.Count > 0)
                {
                    MessageBox.Show(this, "配置已移除，但以下目录删除失败（可能实例仍在运行）：\n" + string.Join("\n", errors.ToArray()), "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            RefreshAll();
        }

        private void OnLaunchSelected(object sender, EventArgs e)
        {
            ProfileItem p = GetSelectedProfile();
            if (p == null) return;
            LaunchProfile(p);
        }

        private void LaunchProfile(ProfileItem p)
        {
            if (!File.Exists(config.AntigravityExe))
            {
                MessageBox.Show(this, "未找到 Antigravity.exe：\n" + config.AntigravityExe, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            try
            {
                Directory.CreateDirectory(p.UserDataDir);
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = config.AntigravityExe;
                string distroArg = string.IsNullOrEmpty(p.Distro)
                    ? " --wsl-distro="
                    : (" --wsl-distro=\"" + p.Distro + "\"");
                psi.Arguments = "--remote-debugging-port=0 --user-data-dir=\"" + p.UserDataDir + "\"" + distroArg;
                psi.UseShellExecute = false;
                psi.WorkingDirectory = Path.GetDirectoryName(config.AntigravityExe);
                psi.EnvironmentVariables["ANTIGRAVITY_USER_DATA_DIR"] = p.UserDataDir;
                if (p.IsolateHome && !string.IsNullOrEmpty(p.HomeDir))
                {
                    Directory.CreateDirectory(p.HomeDir);
                    psi.EnvironmentVariables["HOME"] = p.HomeDir;
                    if (p.IsolateUserProfile)
                    {
                        psi.EnvironmentVariables["USERPROFILE"] = p.HomeDir;
                    }
                }
                Process.Start(psi);
                RefreshAll();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "启动失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void OnStopSelected(object sender, EventArgs e)
        {
            ProfileItem p = GetSelectedProfile();
            if (p == null) return;
            string key = SystemProbe.NormalizePath(p.UserDataDir);
            for (int i = 0; i < runningInstances.Count; i++)
            {
                if (SystemProbe.NormalizePath(runningInstances[i].UserDataDir) == key)
                {
                    try
                    {
                        Process proc = Process.GetProcessById(runningInstances[i].Pid);
                        if (!proc.CloseMainWindow())
                        {
                            proc.Kill();
                        }
                    }
                    catch
                    {
                    }
                }
            }
            RefreshAll();
        }

        private void OnAdoptSelected(object sender, EventArgs e)
        {
            if (lvUnmanaged.SelectedItems.Count == 0) return;
            RunningInstance ri = lvUnmanaged.SelectedItems[0].Tag as RunningInstance;
            if (ri == null) return;

            ProfileItem p = new ProfileItem();
            p.Name = ri.Distro.Length > 0 ? ("WSL-" + ri.Distro) : "Windows-Main";
            p.Distro = ri.Distro;
            p.UserDataDir = ri.UserDataDir;
            p.HomeDir = Path.Combine(ri.UserDataDir, "Home");
            p.IsolateHome = false;
            p.IsolateUserProfile = false;

            if (HasDirectoryConflict(p, null)) return;
            config.Profiles.Add(p);
            SaveConfig();
            RefreshAll();
        }

        private void OnExportConfig(object sender, EventArgs e)
        {
            using (SaveFileDialog sfd = new SaveFileDialog())
            {
                sfd.Filter = "JSON 配置 (*.json)|*.json";
                sfd.FileName = "agy-profiles-backup.json";
                if (sfd.ShowDialog(this) == DialogResult.OK)
                {
                    File.WriteAllText(sfd.FileName, serializer.Serialize(config), SystemProbe.Utf8NoBom);
                }
            }
        }

        private void OnImportConfig(object sender, EventArgs e)
        {
            using (OpenFileDialog ofd = new OpenFileDialog())
            {
                ofd.Filter = "JSON 配置 (*.json)|*.json";
                if (ofd.ShowDialog(this) == DialogResult.OK)
                {
                    try
                    {
                        string raw = File.ReadAllText(ofd.FileName, Encoding.UTF8);
                        AppConfig loaded = serializer.Deserialize<AppConfig>(raw);
                        if (loaded != null)
                        {
                            if (loaded.Profiles == null) loaded.Profiles = new List<ProfileItem>();
                            config = loaded;
                            SaveConfig();
                            RefreshAll();
                        }
                    }
                    catch (Exception ex)
                    {
                        MessageBox.Show(this, "导入失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                }
            }
        }

        private void OnExitManager(object sender, EventArgs e)
        {
            allowExit = true;
            Close();
        }

        private AppConfig LoadConfig()
        {
            try
            {
                if (File.Exists(configPath))
                {
                    string raw = File.ReadAllText(configPath, Encoding.UTF8);
                    AppConfig loaded = serializer.Deserialize<AppConfig>(raw);
                    if (loaded != null)
                    {
                        if (loaded.Profiles == null) loaded.Profiles = new List<ProfileItem>();
                        return loaded;
                    }
                }
            }
            catch
            {
            }
            return new AppConfig();
        }

        private void SaveConfig()
        {
            File.WriteAllText(configPath, serializer.Serialize(config), SystemProbe.Utf8NoBom);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
