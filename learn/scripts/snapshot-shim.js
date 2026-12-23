(function () {
  "use strict";

  function applyFilters(rows, filters, now) {
    var sinceMs = filters.since === "24h" ? 24 * 3600 * 1000 : filters.since === "7d" ? 7 * 24 * 3600 * 1000 : filters.since === "30d" ? 30 * 24 * 3600 * 1000 : null;
    var pages = ["home", "list", "detail"];
    return rows.filter(function (row) {
      if (filters.site) {
        var q = filters.site.trim().toLowerCase();
        if (row.site.toLowerCase().indexOf(q) === -1 && row.siteName.toLowerCase().indexOf(q) === -1) return false;
      }
      if (filters.category && row.categoryGroup !== filters.category) return false;
      if (filters.methodType) {
        if (Array.isArray(row.attemptedMethods)) {
          if (filters.methodType === "unknown") {
            if (row.attemptedMethods.length !== 0) return false;
          } else if (row.attemptedMethods.indexOf(filters.methodType) === -1) {
            return false;
          }
        } else if (row.methodType !== filters.methodType) {
          return false;
        }
      }
      if (filters.pageStatus) {
        var hit = pages.some(function (page) { return row.pages[page].status === filters.pageStatus; });
        if (!hit) return false;
      }
      if (filters.device) {
        if (filters.device === "unknown") {
          if (row.deviceModel !== null) return false;
        } else if (row.deviceModel !== filters.device) {
          return false;
        }
      }
      if (filters.layout) {
        if (filters.layout === "unknown") {
          if (row.layout !== null) return false;
        } else if (row.layout !== filters.layout) {
          return false;
        }
      }
      if (sinceMs !== null) {
        var last = row.lastActivityAt ? Date.parse(row.lastActivityAt) : NaN;
        if (isNaN(last) || now - last > sinceMs) return false;
      }
      return true;
    });
  }

  function safeName(value) {
    return value.replace(/[^A-Za-z0-9._-]/g, function (ch) {
      return "%" + ch.charCodeAt(0).toString(16).padStart(2, "0");
    });
  }

  function rootPath() {
    var base = document.baseURI;
    var i = base.indexOf("?");
    if (i !== -1) base = base.slice(0, i);
    var j = base.indexOf("#");
    if (j !== -1) base = base.slice(0, j);
    return base.replace(/[^/]*$/, "");
  }

  var ROOT = rootPath();
  var nativeFetch = window.fetch.bind(window);
  var nowMs = null;

  function staticJson(path) {
    return nativeFetch(ROOT + path, { headers: { Accept: "application/json" } }).then(function (response) {
      if (!response.ok) throw new Error("请求失败（HTTP " + response.status + "）");
      return response.json();
    });
  }

  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : input && input.url ? input.url : "";
    var parsed;
    try {
      parsed = new URL(url, location.href);
    } catch (error) {
      return nativeFetch(input, init);
    }
    var path = parsed.pathname;
    var m = path.match(/\/api\/(matrix|sites|runs|images)(\/|$)/);
    if (!m) return nativeFetch(input, init);

    var source = parsed.searchParams.get("source") || "sqlite";
    if (source !== "sqlite" && source !== "demo") {
      return Promise.resolve(new Response(JSON.stringify({ error: { code: "bad_source", message: "未知数据源：仅支持 sqlite 或 demo" } }), { status: 400, headers: { "Content-Type": "application/json" } }));
    }

    if (m[1] === "matrix") {
      return staticJson("api/matrix/" + source + ".json").then(function (full) {
        if (nowMs === null) nowMs = Date.parse(full.generatedAt);
        var filters = {
          site: parsed.searchParams.get("site") || undefined,
          category: parsed.searchParams.get("category") || undefined,
          methodType: parsed.searchParams.get("methodType") || undefined,
          pageStatus: parsed.searchParams.get("pageStatus") || undefined,
          since: parsed.searchParams.get("since") || undefined,
          device: parsed.searchParams.get("device") || undefined,
          layout: parsed.searchParams.get("layout") || undefined,
        };
        var rows = applyFilters(full.rows, filters, isNaN(nowMs) ? Date.now() : nowMs);
        var merged = Object.assign({}, full, { rows: rows, total: rows.length, snapshot: true });
        return new Response(JSON.stringify(merged), { status: 200, headers: { "Content-Type": "application/json" } });
      });
    }
    if (m[1] === "sites") {
      var site = decodeURIComponent(path.slice(path.indexOf("/api/sites/") + "/api/sites/".length));
      return staticJson("api/sites/" + source + "/" + safeName(site) + ".json").then(function (data) {
        return new Response(JSON.stringify(Object.assign({ snapshot: true }, data)), { status: 200, headers: { "Content-Type": "application/json" } });
      }, function () {
        return new Response(JSON.stringify({ error: { code: "site_not_found", message: "未找到站点：" + site } }), { status: 404, headers: { "Content-Type": "application/json" } });
      });
    }
    if (m[1] === "runs") {
      var key = decodeURIComponent(path.slice(path.indexOf("/api/runs/") + "/api/runs/".length));
      if (!/^\d+$/.test(key)) {
        return Promise.resolve(new Response(JSON.stringify({ error: { code: "run_not_found", message: "未找到运行：" + key } }), { status: 404, headers: { "Content-Type": "application/json" } }));
      }
      return staticJson("api/runs/" + source + "/" + key + ".json").then(function (data) {
        return new Response(JSON.stringify(Object.assign({ snapshot: true }, data)), { status: 200, headers: { "Content-Type": "application/json" } });
      }, function () {
        return new Response(JSON.stringify({ error: { code: "run_not_found", message: "未找到运行：" + key } }), { status: 404, headers: { "Content-Type": "application/json" } });
      });
    }
    var token = path.slice(path.indexOf("/api/images/") + "/api/images/".length);
    return nativeFetch(ROOT + "api/images/" + token, init);
  };

  window.__LEARN_SNAPSHOT__ = { root: ROOT, applyFilters: applyFilters };
})();
