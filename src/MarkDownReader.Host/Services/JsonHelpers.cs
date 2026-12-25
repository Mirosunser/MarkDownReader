using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MarkDownReader.Host.Services;

/// <summary>Shared System.Text.Json configuration (camelCase on the wire).</summary>
public static class JsonDefaults
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        WriteIndented = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    public static readonly JsonSerializerOptions StateFileOptions = new(Options)
    {
        WriteIndented = true,
    };
}

/// <summary>An expected, user-presentable failure with a stable machine code.</summary>
public sealed class BridgeException : Exception
{
    public string Code { get; }

    public BridgeException(string code, string message) : base(message)
    {
        Code = code;
    }

    public BridgeException(string code, string message, Exception inner) : base(message, inner)
    {
        Code = code;
    }
}

/// <summary>
/// Small, tolerant reader over the JSON "params" object of an IPC request.
/// JSON numbers/bools/strings arrive as JsonElement values; this helper normalizes access.
/// </summary>
public readonly struct JsonParams
{
    private readonly JsonElement _element;

    public JsonParams(JsonElement element)
    {
        _element = element;
    }

    public bool IsObject => _element.ValueKind == JsonValueKind.Object;

    private bool TryGet(string name, out JsonElement value)
    {
        value = default;
        if (_element.ValueKind != JsonValueKind.Object) return false;
        if (_element.TryGetProperty(name, out value)) return true;
        foreach (var property in _element.EnumerateObject())
        {
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = property.Value;
                return true;
            }
        }
        return false;
    }

    public bool Has(string name) => TryGet(name, out var value) && value.ValueKind != JsonValueKind.Null && value.ValueKind != JsonValueKind.Undefined;

    public string RequireString(string name)
    {
        if (!TryGet(name, out var value) || value.ValueKind != JsonValueKind.String)
        {
            throw new BridgeException("INVALID_PARAMS", $"参数 {name} 必须是字符串。");
        }
        return value.GetString() ?? string.Empty;
    }

    public string? GetString(string name, string? fallback = null)
    {
        if (!TryGet(name, out var value) || value.ValueKind == JsonValueKind.Null || value.ValueKind == JsonValueKind.Undefined)
        {
            return fallback;
        }
        if (value.ValueKind != JsonValueKind.String)
        {
            throw new BridgeException("INVALID_PARAMS", $"参数 {name} 必须是字符串。");
        }
        return value.GetString() ?? fallback;
    }

    public bool GetBool(string name, bool fallback = false)
    {
        if (!TryGet(name, out var value) || value.ValueKind == JsonValueKind.Null || value.ValueKind == JsonValueKind.Undefined)
        {
            return fallback;
        }
        if (value.ValueKind == JsonValueKind.True) return true;
        if (value.ValueKind == JsonValueKind.False) return false;
        throw new BridgeException("INVALID_PARAMS", $"参数 {name} 必须是布尔值。");
    }

    /// <summary>Read an array of strings. When required is false and the property is absent, returns null.</summary>
    public IReadOnlyList<string>? GetStringList(string name, bool required = false)
    {
        if (!TryGet(name, out var value) || value.ValueKind == JsonValueKind.Null || value.ValueKind == JsonValueKind.Undefined)
        {
            if (required) throw new BridgeException("INVALID_PARAMS", $"缺少参数 {name}。");
            return null;
        }
        if (value.ValueKind != JsonValueKind.Array)
        {
            throw new BridgeException("INVALID_PARAMS", $"参数 {name} 必须是字符串数组。");
        }
        var list = new List<string>();
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String)
            {
                var text = item.GetString();
                if (!string.IsNullOrEmpty(text)) list.Add(text);
            }
            else if (item.ValueKind != JsonValueKind.Null)
            {
                throw new BridgeException("INVALID_PARAMS", $"参数 {name} 必须是字符串数组。");
            }
        }
        return list;
    }

    public JsonElement? GetElement(string name)
    {
        if (!TryGet(name, out var value) || value.ValueKind == JsonValueKind.Null || value.ValueKind == JsonValueKind.Undefined)
        {
            return null;
        }
        return value;
    }
}

/// <summary>Helpers that build the exact IPC wire envelopes.</summary>
public static class BridgeJson
{
    public static string Success(JsonElement? id, object? result)
    {
        var envelope = new System.Text.Json.Nodes.JsonObject
        {
            ["id"] = IdNode(id),
            ["ok"] = true,
            ["result"] = result is null ? null : JsonSerializer.SerializeToNode(result, JsonDefaults.Options),
        };
        return envelope.ToJsonString(JsonDefaults.Options);
    }

    public static string Failure(JsonElement? id, string error, string? code = null)
    {
        var envelope = new System.Text.Json.Nodes.JsonObject
        {
            ["id"] = IdNode(id),
            ["ok"] = false,
            ["error"] = error,
        };
        if (!string.IsNullOrEmpty(code)) envelope["code"] = code;
        return envelope.ToJsonString(JsonDefaults.Options);
    }

    public static string Event(string eventName, object? payload)
    {
        var envelope = new System.Text.Json.Nodes.JsonObject
        {
            ["event"] = eventName,
            ["payload"] = payload is null ? null : JsonSerializer.SerializeToNode(payload, JsonDefaults.Options),
        };
        return envelope.ToJsonString(JsonDefaults.Options);
    }

    private static System.Text.Json.Nodes.JsonNode? IdNode(JsonElement? id)
    {
        if (id is not { } element) return null;
        return element.ValueKind == JsonValueKind.Undefined ? null : System.Text.Json.Nodes.JsonNode.Parse(element.GetRawText());
    }
}
