using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace VipVideo;

/// <summary>
/// 配置与历史持久化：等价 Electron 版 main.js 的 vlist.json / history.json 逻辑。
/// 用户数据目录：%AppData%\VipVideo
/// </summary>
public sealed class ConfigStore
{
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

    public string AppDataDir { get; }
    public string UserVlistPath => Path.Combine(AppDataDir, "vlist.json");
    public string HistoryPath => Path.Combine(AppDataDir, "history.json");
    public string SignaturePath => Path.Combine(AppDataDir, "vlist-default-signature.json");
    /// <summary>上一次应用的默认 vlist 快照，作为三方合并的 base，用于识别"开发者删除的条目"</summary>
    public string AppliedDefaultPath => Path.Combine(AppDataDir, "vlist-applied-default.json");
    public string BackupsDir => Path.Combine(AppDataDir, "vlist-backups");
    public string EditLogPath => Path.Combine(AppDataDir, "vlist-edit-log.json");

    private string DefaultVlistPath => Path.Combine(AppContext.BaseDirectory, "web", "vlist.json");

    public JsonObject VlistData { get; private set; } = new();
    public string VlistJsonContent { get; private set; } = "{}";

    public List<Dictionary<string, object?>> HistoryData { get; private set; } = new();

    public ConfigStore()
    {
        AppDataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "VipVideo");
        Directory.CreateDirectory(AppDataDir);
    }

    public void Initialize()
    {
        EnsureUserVlistExists();
        if (File.Exists(DefaultVlistPath))
        {
            var defaultContent = File.ReadAllText(DefaultVlistPath);
            RepairMalformedVlistUrls(defaultContent);
            SyncUserVlistWithDefault(defaultContent);
        }
        ReloadVlist();
        LoadHistory();
    }

    public void ReloadVlist()
    {
        var path = File.Exists(UserVlistPath) ? UserVlistPath : DefaultVlistPath;
        try
        {
            VlistJsonContent = File.ReadAllText(path);
            VlistData = JsonNode.Parse(VlistJsonContent) as JsonObject ?? new JsonObject();
        }
        catch
        {
            VlistData = new JsonObject { ["list"] = new JsonArray(), ["platformlist"] = new JsonArray() };
            VlistJsonContent = VlistData.ToJsonString(JsonOptions);
        }
    }

    public string DefaultVlistContent()
        => File.Exists(DefaultVlistPath)
            ? File.ReadAllText(DefaultVlistPath)
            : "{\"list\": [], \"platformlist\": []}";

    /// <summary>返回 null 表示成功，否则返回错误描述</summary>
    public string? SaveVlistContent(string content)
    {
        JsonObject parsed;
        try { parsed = JsonNode.Parse(content) as JsonObject ?? throw new Exception("根节点不是对象"); }
        catch (Exception ex) { return "JSON 格式错误: " + ex.Message; }

        try
        {
            Directory.CreateDirectory(BackupsDir);
            if (File.Exists(UserVlistPath))
            {
                var stamp = DateTime.UtcNow.ToString("yyyy-MM-ddTHH-mm-ss-fffZ");
                File.Copy(UserVlistPath, Path.Combine(BackupsDir, $"vlist-{stamp}.json"));
                PruneBackups(10);
            }

            var log = new List<JsonObject>();
            if (File.Exists(EditLogPath))
            {
                try
                {
                    var arr = JsonNode.Parse(File.ReadAllText(EditLogPath)) as JsonArray;
                    if (arr != null)
                        log = arr.OfType<JsonObject>().ToList();
                }
                catch { /* 损坏则重建 */ }
            }
            log.Add(new JsonObject
            {
                ["time"] = DateTime.UtcNow.ToString("O"),
                ["lines"] = parsed["list"] is JsonArray la ? la.Count : 0
            });
            File.WriteAllText(EditLogPath, new JsonArray(log.TakeLast(50).ToArray()).ToJsonString(JsonOptions));

            File.WriteAllText(UserVlistPath, content, Encoding.UTF8);
            VlistData = parsed;
            VlistJsonContent = content;
            return null;
        }
        catch (Exception ex)
        {
            return ex.Message;
        }
    }

    // ---------------- 历史 ----------------

    public void LoadHistory()
    {
        try
        {
            var json = File.ReadAllText(HistoryPath);
            HistoryData = JsonSerializer.Deserialize<List<Dictionary<string, object?>>>(json) ?? new();
        }
        catch
        {
            HistoryData = new();
            SaveHistory();
        }
    }

    private static string Str(object? v) => v is string s ? s : "";

    public void SaveHistory(Dictionary<string, object?> payload)
    {
        var requested = Str(payload.GetValueOrDefault("url"));
        var final = Str(payload.GetValueOrDefault("finalUrl"));
        var url = string.IsNullOrEmpty(requested) ? final : requested;
        if (string.IsNullOrEmpty(url)) return;

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var update = payload.GetValueOrDefault("update") is bool b && b;
        var requestedUrl = Str(payload.GetValueOrDefault("requestedUrl"));

        if (update && !string.IsNullOrEmpty(requestedUrl))
        {
            var idx = HistoryData.FindIndex(h =>
                Str(h.GetValueOrDefault("requestedUrl")) == requestedUrl &&
                now - ToLong(h.GetValueOrDefault("timestamp")) < 60000);
            if (idx >= 0)
            {
                var old = HistoryData[idx];
                old["finalUrl"] = Pick(Str(payload.GetValueOrDefault("finalUrl")), Str(old.GetValueOrDefault("finalUrl")), url);
                old["title"] = Pick(Str(payload.GetValueOrDefault("title")), Str(old.GetValueOrDefault("title")));
                old["line"] = Pick(Str(payload.GetValueOrDefault("line")), Str(old.GetValueOrDefault("line")));
                old["sourceUrl"] = Pick(Str(payload.GetValueOrDefault("sourceUrl")), Str(old.GetValueOrDefault("sourceUrl")));
                old["updatedAt"] = now;
                HistoryData[idx] = old;
                SaveHistory();
                return;
            }
        }

        HistoryData.Insert(0, new Dictionary<string, object?>
        {
            ["url"] = url,
            ["title"] = Pick(Str(payload.GetValueOrDefault("title")), "未知页面"),
            ["requestedUrl"] = string.IsNullOrEmpty(requestedUrl) ? url : requestedUrl,
            ["finalUrl"] = Str(payload.GetValueOrDefault("finalUrl")),
            ["sourceUrl"] = Str(payload.GetValueOrDefault("sourceUrl")),
            ["line"] = Str(payload.GetValueOrDefault("line")),
            ["kind"] = Str(payload.GetValueOrDefault("kind")),
            ["timestamp"] = now
        });
        if (HistoryData.Count > 100)
            HistoryData = HistoryData.Take(100).ToList();
        SaveHistory();
    }

    private static string Pick(string first, params string[] fallbacks)
    {
        if (!string.IsNullOrEmpty(first)) return first;
        foreach (var f in fallbacks) if (!string.IsNullOrEmpty(f)) return f;
        return "";
    }

    private static long ToLong(object? v)
        => v is long l ? l : v is int i ? i : v is double d ? (long)d : 0;

    // 历史写盘串行化：快速切换平台时会连续收到多条 save-history，
    // 同步 File.WriteAllText 会卡住 UI。调用线程先序列化快照（快），
    // 实际写盘丢到线程池并用信号量保证顺序，不阻塞主线程。
    private readonly SemaphoreSlim _historyWriteLock = new(1, 1);

    private void SaveHistory()
    {
        var path = HistoryPath;
        var json = JsonSerializer.Serialize(HistoryData, JsonOptions);
        _ = Task.Run(async () =>
        {
            await _historyWriteLock.WaitAsync();
            try { File.WriteAllText(path, json); }
            catch { /* ignore */ }
            finally { _historyWriteLock.Release(); }
        });
    }

    public void ClearHistory()
    {
        HistoryData = new();
        SaveHistory();
    }

    public bool IsVipPlatformUrl(string url)
    {
        if (VlistData["platformlist"] is not JsonArray platforms) return false;
        foreach (var node in platforms)
        {
            if (node is not JsonObject p) continue;
            var baseUrl = p["url"]?.GetValue<string>();
            if (string.IsNullOrEmpty(baseUrl)) continue;
            if ((url == baseUrl || url.StartsWith(baseUrl, StringComparison.Ordinal)) &&
                p["canvip"]?.GetValue<int>() == 1)
                return true;
        }
        return false;
    }

    // ---------------- 私有工具 ----------------

    private void EnsureUserVlistExists()
    {
        if (!File.Exists(UserVlistPath) && File.Exists(DefaultVlistPath))
            File.Copy(DefaultVlistPath, UserVlistPath);
    }

    private static string Stamp()
        => DateTime.UtcNow.ToString("yyyy-MM-ddTHH-mm-ss-fffZ");

    private void PruneBackups(int limit)
    {
        var files = Directory.GetFiles(BackupsDir, "*.json").OrderBy(f => f).ToList();
        foreach (var f in files.Take(Math.Max(0, files.Count - limit)))
            try { File.Delete(f); } catch { }
    }

    private void RepairMalformedVlistUrls(string defaultContent)
    {
        try
        {
            var defaultObj = JsonNode.Parse(defaultContent) as JsonObject;
            var userObj = JsonNode.Parse(File.ReadAllText(UserVlistPath)) as JsonObject;
            if (defaultObj?["list"] is not JsonArray defaultList || userObj?["list"] is not JsonArray userList) return;

            var byName = new Dictionary<string, string>();
            foreach (var n in defaultList)
                if (n is JsonObject o && o["name"] != null && o["url"] != null)
                    byName[o["name"]!.GetValue<string>()] = o["url"]!.GetValue<string>();

            var repaired = 0;
            foreach (var n in userList)
            {
                if (n is not JsonObject item) continue;
                var url = item["url"]?.GetValue<string>();
                var name = item["name"]?.GetValue<string>();
                if (string.IsNullOrEmpty(url) || !IsBareDomain(url) || string.IsNullOrEmpty(name)) continue;
                if (byName.TryGetValue(name, out var good) && !IsBareDomain(good))
                {
                    item["url"] = good;
                    repaired++;
                }
            }
            if (repaired == 0) return;

            Directory.CreateDirectory(BackupsDir);
            File.Copy(UserVlistPath, Path.Combine(BackupsDir, $"vlist-preurlfix-{Stamp()}.json"));
            File.WriteAllText(UserVlistPath, userObj.ToJsonString(JsonOptions));
        }
        catch { /* ignore */ }
    }

    private static bool IsBareDomain(string u)
    {
        if (!Uri.TryCreate(u, UriKind.Absolute, out var uri)) return false;
        return string.IsNullOrEmpty(uri.Query) && (string.IsNullOrEmpty(uri.AbsolutePath) || uri.AbsolutePath == "/");
    }

    /// <summary>
    /// 默认优先三方合并：base（上次默认快照）/ new（当前默认）/ user（用户配置）。
    /// 新增/删除/更改以 new 为准；仅保留用户独有条目（base/new 都没有）。
    /// </summary>
    private void SyncUserVlistWithDefault(string defaultContent)
    {
        try
        {
            var previous = File.Exists(SignaturePath)
                ? (JsonNode.Parse(File.ReadAllText(SignaturePath)) as JsonObject)?["signature"]?.GetValue<string>()
                : null;
            var signature = Sha256(defaultContent);

            var defaultObj = JsonNode.Parse(defaultContent) as JsonObject;
            var userObj = File.Exists(UserVlistPath)
                ? JsonNode.Parse(File.ReadAllText(UserVlistPath)) as JsonObject
                : null;
            if (defaultObj == null || userObj == null) return;

            // 读取 base 快照；首次运行（无快照）时把当前用户配置当作 base，
            // 避免把升级前已存在的用户条目误判为"用户独有"。
            JsonObject baseObj;
            if (File.Exists(AppliedDefaultPath) &&
                JsonNode.Parse(File.ReadAllText(AppliedDefaultPath)) is JsonObject parsedBase)
                baseObj = parsedBase;
            else
                baseObj = (JsonObject)userObj.DeepClone();

            // 顶层字段：以默认为准，保留用户独有键
            foreach (var kv in defaultObj)
                userObj[kv.Key] = kv.Value?.DeepClone();

            var originalJson = ((JsonObject)userObj.DeepClone()).ToJsonString(JsonOptions);
            foreach (var key in new[] { "categorylist", "platformlist", "list" })
            {
                var baseItems = baseObj[key] as JsonArray ?? new JsonArray();
                var newItems = defaultObj[key] as JsonArray ?? new JsonArray();
                var userItems = userObj[key] as JsonArray ?? new JsonArray();
                userObj[key] = MergeVlistArray(baseItems, newItems, userItems, key);
            }
            var mergedJson = userObj.ToJsonString(JsonOptions);

            if (previous != signature || originalJson != mergedJson)
            {
                Directory.CreateDirectory(BackupsDir);
                if (File.Exists(UserVlistPath))
                    File.Copy(UserVlistPath, Path.Combine(BackupsDir, $"vlist-premerge-{Stamp()}.json"), true);
                File.WriteAllText(UserVlistPath, mergedJson, Encoding.UTF8);
            }

            // 更新 base 快照与签名
            File.WriteAllText(AppliedDefaultPath, defaultObj.ToJsonString(JsonOptions), Encoding.UTF8);
            File.WriteAllText(SignaturePath, new JsonObject
            {
                ["signature"] = signature,
                ["appliedAt"] = DateTime.UtcNow.ToString("O")
            }.ToJsonString(JsonOptions), Encoding.UTF8);
        }
        catch { /* ignore */ }
    }

    /// <summary>new 为主体；保留 user 独有；剔除 base 已被开发者删除的条目。</summary>
    private static JsonArray MergeVlistArray(JsonArray baseItems, JsonArray newItems, JsonArray userItems, string arrayKey)
    {
        var result = new JsonArray();
        var seen = new HashSet<string>();
        var seenNames = new HashSet<string>();

        void AppendIfNew(JsonObject o)
        {
            var ks = KeysOf(o, arrayKey).ToList();
            if (ks.Count == 0 || ks.Any(seen.Contains)) return;
            var name = o["name"]?.GetValue<string>();
            if (!string.IsNullOrEmpty(name))
            {
                if (!seenNames.Add(name)) return;
            }
            result.Add(o.DeepClone());
            foreach (var k in ks) seen.Add(k);
        }

        // 1) 新默认全部加入（以我的为准）
        foreach (var n in newItems)
            if (n is JsonObject o) AppendIfNew(o);

        // 2) 用户条目：仅保留既不在 base、也不在 new 中的（用户独有）
        var newKeys = new HashSet<string>();
        var baseKeys = new HashSet<string>();
        foreach (var n in newItems) if (n is JsonObject o) foreach (var k in KeysOf(o, arrayKey)) newKeys.Add(k);
        foreach (var n in baseItems) if (n is JsonObject o) foreach (var k in KeysOf(o, arrayKey)) baseKeys.Add(k);
        foreach (var n in userItems)
        {
            if (n is not JsonObject o) continue;
            var ks = KeysOf(o, arrayKey).ToList();
            if (ks.Count == 0 || ks.Any(k => newKeys.Contains(k) || baseKeys.Contains(k))) continue;
            AppendIfNew(o);
        }
        return result;
    }

    private static IEnumerable<string> KeysOf(JsonObject item, string arrayKey)
    {
        if (arrayKey == "categorylist" && item["id"] != null)
        {
            yield return $"id:{item["id"]}";
            yield break;
        }
        if (item["name"] != null) yield return $"name:{item["name"]}";
        if (item["url"] != null) yield return $"url:{item["url"]}";
    }

    private static string Sha256(string text)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(text));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }
}
