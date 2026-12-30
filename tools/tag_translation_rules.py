"""主站和共创绘集共用的译法、拦截判断和缺项处理。只依赖标准库。"""
import re

# 超长的「tag」多半是整段粘进来的碎片，不查也不交给 AI。
MAX_KEY_LENGTH = 300

# ---- 分词与查表键（与 tag-zh-core.js 逐条一致）----

SEPARATOR = re.compile(r"(\r\n|\r|\n|,|，)")
WEIGHT_PREFIX = re.compile(r"^-?\d+(?:\.\d+)?::")
SD_WEIGHT_SUFFIX = re.compile(r":\s*-?\d+(?:\.\d+)?$")
# 需要翻译的文字：英文字母、韩文、日文假名。纯中文片段不用翻，查表键给空串。
NEEDS_ZH = re.compile(r"[a-z가-힣ᄀ-ᇿ㄰-㆏぀-ヿ]", re.IGNORECASE)
SPACES = re.compile(r"[\s\ufeff]+")


def bare_tag(piece: str) -> str:
    """剥掉权重与括号语法后的 tag：小写、下划线当空格、压空白；画师前缀原样保留。"""
    # 括号前不管几个反斜杠都算一次转义（\\( 多是 JSON 转义套了两层）
    text = re.sub(r"\\+\)", "\x02", re.sub(r"\\+\(", "\x01", str(piece or "").replace("\ufeff", " ")))
    for _ in range(12):
        before = text
        text = text.strip()
        text = WEIGHT_PREFIX.sub("", text)
        if text.endswith("::"):
            text = text[:-2]
        text = text.strip('{}[]"')
        while text.startswith("(") and text.count("(") > text.count(")"):
            text = text[1:]
        while text.endswith(")") and text.count(")") > text.count("("):
            text = text[:-1]
        if text.startswith("(") and text.endswith(")"):
            text = text[1:-1]
        # 转义括号本来是字面括号（hatsune miku \(cosplay\)）；但把整段连权重一起包住的
        # \(hands up:1.1\) 是被误转义的 SD 权重，拆掉一层，下面照常去权重。
        if (text.startswith("\x01") and text.endswith("\x02")
                and SD_WEIGHT_SUFFIX.search(text.lstrip("\x01").rstrip("\x02").strip())):
            text = text[1:-1]
        text = SD_WEIGHT_SUFFIX.sub("", text)
        if text == before:
            break
    text = text.replace("\x01", "(").replace("\x02", ")")
    return SPACES.sub(" ", text.replace("_", " ")).strip().lower()


def tag_key(piece: str) -> str:
    """一段 tag 原文 → 查表键；不值得查的（空、纯中文、画师前缀、超长）返回空串。"""
    key = bare_tag(piece)
    if not key or not NEEDS_ZH.search(key) or key.startswith("artist:") or len(key) > MAX_KEY_LENGTH:
        return ""
    return key


MARKUP = re.compile(r"^</?[a-z][^>]*>$")


def ai_eligible(key: str) -> bool:
    """值得交给 AI 的缺译键：排除 <style> 这类标记、漏了逗号粘成一串的碎片和残留权重语法。"""
    if "::" in key or MARKUP.match(key) or len(key) > 200:
        return False
    return " " in key or len(key) <= 40


def split_pieces(text: str) -> list[str]:
    """按逗号 / 全角逗号 / 换行切段，返回每段原文（不含分隔符）。"""
    return [part for part in SEPARATOR.split(str(text or "")) if part and not SEPARATOR.fullmatch(part)]


def artist_name(piece: str) -> str:
    """artist:xxx 形式的画师名（归一后），不是则空串。"""
    text = str(piece or "").replace("\ufeff", " ").strip()
    for _ in range(6):
        before = text
        text = WEIGHT_PREFIX.sub("", text.strip()).strip("{}[]() ")
        if text.endswith("::"):
            text = text[:-2]
        if text == before:
            break
    lower = SPACES.sub(" ", text.replace("_", " ")).strip().lower()
    return lower[len("artist:"):].strip() if lower.startswith("artist:") else ""


# 生成静态表和私有词包都用这份缩写释义。优先保留已有的有效中文。
ABBREVIATIONS = {"3d": "三维渲染（3D CG）", "2d": "二维（2D）", "cgi": "计算机生成图像（CGI）"}
ABBREVIATIONS.update({"jpeg": "JPEG 图像", "hdr": "高动态范围（HDR）", "cg": "计算机绘图（CG）"})
for size in ("2K", "4K", "8K", "16K", "720p", "1080p", "1440p", "2160p"):
    ABBREVIATIONS[size.lower()] = size + " 分辨率"


def abbreviation_fallback(tag, *values):
    if tag in ABBREVIATIONS and not any(re.search(r"[\u3400-\u9fff]", value) for value in values):
        return ABBREVIATIONS[tag]
    return None


def supplement_abbreviations(data):
    for tag in ABBREVIATIONS:
        if zh := abbreviation_fallback(tag, *(data[k].get(tag, "") for k in ("m", "d", "a"))):
            data["d"][tag] = zh


QUOTES = "\"'“”‘’「」『』"
CONTENT_BLOCK_CODES = {
    "PROHIBITED_CONTENT", "SAFETY", "BLOCKLIST", "IMAGE_SAFETY",
    "CONTENT_FILTER", "CONTENT_POLICY_VIOLATION", "PROMPT_BLOCKED",
}


def content_block_reason(payload) -> str:
    """Read explicit provider safety signals, never the user's prompt text."""
    if not isinstance(payload, dict):
        return ""
    error = payload.get("error")
    if isinstance(error, str):
        error = {"message": error}
    if isinstance(error, dict):
        message = str(error.get("message") or "")
        lower = message.casefold()
        if any(marker in lower for marker in (
            "无权访问", "无权使用", "invalid api key", "invalid_api_key",
            "model_not_allowed", "model not allowed", "permission denied", "unauthorized",
        )):
            return ""
        for field in (error.get("code"), error.get("type")):
            code = str(field or "").upper()
            if code in CONTENT_BLOCK_CODES:
                return code
        matched = re.search(r"\b(PROHIBITED_CONTENT|CONTENT_FILTER|CONTENT_POLICY_VIOLATION|PROMPT_BLOCKED|IMAGE_SAFETY|BLOCKLIST)\b", message, re.IGNORECASE)
        if matched:
            return matched.group(1).upper()
        if re.search(r":\s*SAFETY\b", message, re.IGNORECASE):
            return "SAFETY"
    feedback = payload.get("promptFeedback") or payload.get("prompt_feedback")
    if isinstance(feedback, dict):
        code = str(feedback.get("blockReason") or feedback.get("block_reason") or "").upper()
        if code in CONTENT_BLOCK_CODES or code == "OTHER":
            return code
    for item in [*(payload.get("choices") or []), *(payload.get("candidates") or [])]:
        if not isinstance(item, dict):
            continue
        code = str(item.get("finish_reason") or item.get("finishReason") or "").strip().upper()
        # Google 兼容接口可能只返回 finish_reason="content_filter: OTHER"，不带 message。
        # 只匹配明确的 content_filter 前缀，普通 OTHER 仍作为不可用响应处理。
        kind, separator, detail = code.partition(":")
        if separator and kind.strip() == "CONTENT_FILTER":
            detail = detail.strip()
            return "CONTENT_FILTER" + (":" + detail if re.fullmatch(r"[A-Z_]{1,64}", detail) else "")
        if code in CONTENT_BLOCK_CODES:
            return code
        message = item.get("message")
        if isinstance(message, dict) and message.get("refusal"):
            return "MODEL_REFUSAL"
    return ""

SYSTEM_PROMPT = (
    "你是 NovelAI / Danbooru 提示词标签的中文译者。把每个标签翻成简短的中文词典释义；"
    "标签多为英文，也可能是韩文或日文的词句，一律译成简体中文。\n"
    "规则：\n"
    "1) 只给译名，不解释、不加引号、不加标点结尾；一般 2-12 个汉字，信息量贴近原文。\n"
    "2) 角色名、作品名、专有名词用通行中文译名；没有通行译名就音译。\n"
    "3) 明显拼写错误按本意翻译，并在末尾加「（原文拼写有误）」。\n"
    "4) 自然语言按完整句意翻译，不要压缩成词。区分材质、颜色、物种与专名。"
    "保留动作方向、数量、构图、光影、语气和否定范围，按中文习惯组织句子，不增添细节。\n"
    "5) 画师名、无意义碎片、纯符号无法翻译时，返回空字符串。\n"
    "6) 成人向词汇按医学 / 常见中文用语直译，不回避、不评价。\n"
    "只输出 JSON 对象：键是输入编号（字符串），值是译名。不要输出别的内容。"
)

def clean(value, key: str) -> str:
    """模型返回值 → 可用译名；不合格返回空串（这个键留给下次跑批或人工）。"""
    text = (value if isinstance(value, str) else "").strip().strip(QUOTES).strip()
    text = re.sub(r"\s+", " ", text)
    if not text or len(text) > 160:
        return ""
    if text.lower() == key.lower():
        return ""
    if not re.search(r"[一-鿿]", text):  # 一个汉字都没有 = 没翻译
        return ""
    return text



def checked_translation(value, key):
    """显式空值或原样返回才记无译名。漏号和不合格译文保留补译机会。"""
    if not isinstance(value, str):
        return None
    if not value.strip() or value.strip().casefold() == key.strip().casefold():
        return ""
    return clean(value, key) or None


def bisect_items(items):
    """只拆原列表，不改写内容。父批返回的正常项目由调用方保留。"""
    middle = len(items) // 2
    if not middle:
        raise ValueError("不能再拆单项")
    return items[:middle], items[middle:]


def unique_object(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError("译文编号重复")
        out[key] = value
    return out


def missing_groups(batch, missing, repeated):
    """仅把漏掉的项重新发送一次。整组持续漏号时按原顺序二分，单项到此为止。"""
    if not missing:
        return ()
    if not repeated or len(missing) < len(batch):
        return (missing,)
    return bisect_items(missing) if len(missing)>1 else ()
