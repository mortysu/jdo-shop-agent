import { renderMatrix } from "./views/matrix.js";
import { renderSiteDetail } from "./views/site-detail.js";
import { appRoot, errorHtml } from "./ui.js";
import type { SourceKind } from "./api.js";

/** 从 URL 读取数据源；未知值回退真实只读数据。 */
function currentSource(params: URLSearchParams): SourceKind {
  return params.get("source") === "demo" ? "demo" : "sqlite";
}

/** 按 URL 渲染矩阵或详情；页面跳转用普通链接，筛选变化用 replaceState。 */
function renderCurrent(): void {
  const root = appRoot();
  const params = new URLSearchParams(location.search);
  const source = currentSource(params);
  const view = params.get("view") ?? "matrix";
  if (view === "detail") {
    void renderSiteDetail(root, source, params).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      root.innerHTML = errorHtml(message);
    });
    return;
  }
  void renderMatrix(root, source, params).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    root.innerHTML = errorHtml(message);
  });
}

window.addEventListener("popstate", renderCurrent);
void renderCurrent();
