import { notFound, parseBucketPath } from "@/utils/bucket";

export async function onRequestGet(context) {
  const [bucket, path] = parseBucketPath(context);
  if (!bucket) return notFound();

  const rawPath = context.request.url.split("/raw/")[1] || "";
  const pubUrl =
    context.env["PUBURL"].replace(/\/+$/, "") + "/" + rawPath;

  // 缩略图：代理并设置长缓存（走边缘缓存，重复访问不消耗 Worker）
  if (path.startsWith("_$flaredrive$/thumbnails/")) {
    const response = await fetch(
      new Request(pubUrl, {
        headers: context.request.headers,
        method: context.request.method,
        redirect: "follow",
      })
    );
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    return new Response(response.body, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  // 普通文件：302 直连 R2 公网地址，避免 Worker 转发带来的延迟与流量
  return Response.redirect(pubUrl, 302);
}
