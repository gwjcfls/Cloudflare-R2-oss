export function get_auth_status(context, allowGuest = true) {
    var rawPath = context.request.url.split("/api/write/items/")[1] || ""
    var dopath = rawPath
    try { dopath = decodeURIComponent(rawPath) } catch (e) { dopath = rawPath }
    // 上传（PUT）允许 guest 写入其授权目录；删除（DELETE）传 allowGuest=false 强制要求登录
    if (allowGuest && context.env["GUEST"]) {
        if (dopath.startsWith("_$flaredrive$/thumbnails/")) return true;
        const allow_guest = context.env["GUEST"].split(",")
        for (var aa of allow_guest) {
            if (aa == "*") {
                return true
            } else if (dopath.startsWith(aa)) {
                return true
            }
        }
    }
    var headers = new Headers(context.request.headers);
    if (!headers.get('Authorization')) return false
    const Authorization = headers.get('Authorization').split("Basic ")[1]
    const account = atob(Authorization);
    if (!account) return false
    if (!context.env[account]) return false
    if (dopath.startsWith("_$flaredrive$/thumbnails/")) return true;
    const allow = context.env[account].split(",")
    for (var a of allow) {
        if (a == "*") {
            return true
        } else if (dopath.startsWith(a)) {
            return true
        }
    }
    return false;
  }
