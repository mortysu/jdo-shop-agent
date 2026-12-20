import { renderMatrix } from "./views/matrix.js";
import { loadStyles, renderStudio } from "./studio/shell.js";
import { renderSiteDetail } from "./views/site-detail.js";
import { appRoot, errorHtml } from "./ui.js";
import type { SourceKind } from "./api.js";

/** 从 URL 读取数据源；未知值回退真实只读数据。 */
function currentSource(params: URLSearchParams): SourceKind {
  return params.get("source") === "demo" ? "demo" : "sqlite";
}

/** 默认进入学习工作区，已有矩阵和详情链接按原来的筛选条件和证据序号打开。 */
function renderCurrent(): void {
  const root = appRoot();
  const params = new URLSearchParams(location.search);
  const source = currentSource(params);
  document.querySelector(".sd-return")?.remove();
  const view = params.get("view") ?? "studio";
  // 默认入口使用学习工作区，旧矩阵、筛选和回放深链接仍按原参数工作。
  if (view === "studio") {
    void renderStudio(root, source).catch((error: unknown) => {
      root.innerHTML = errorHtml(error instanceof Error ? error.message : String(error));
    });
    return;
  }
  loadStyles();
  const back = document.createElement("aside");
  back.className = "sd-return";
  const path = `?view=studio&source=${source}&site=${encodeURIComponent(params.get("site") ?? params.get("fSite") ?? "")}`;
  back.innerHTML = `<a href="${path}">← 站点学习中心</a><a href="${path}&page=dictionary">方法与标签字典</a>`;
  root.before(back);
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
