import { escapeHtml as h } from "../ui.js";
import { method, technologies, validate } from "./dictionary.js";
import { siteTitle } from "./shell.js";
/** 渲染对象专属标签。只接受文本，保留用户顺序。 */
export function tags(item) {
    return `<span class="sd-tags">${item.tags.map(t => `<span>${h(t)}</span>`).join("")}</span>`;
}
/** 构造候选方法编辑行；技术与实现名称分开，避免把同技术的多个方法合并。 */
function methodRow(m, primary) {
    return `<fieldset data-mid="${h(m.id)}">
    <div class="sd-flex"><input type="radio" name="primary" value="${h(m.id)}" aria-label="设为默认方法" ${m.id === primary ? "checked" : ""}>
    <select aria-label="技术类型">${technologies.map(t => `<option ${t === m.tech ? "selected" : ""}>${t}</option>`).join("")}</select>
    <input name="methodName" aria-label="实现名称" value="${h(m.name)}" maxlength="60" required placeholder="实现名称">
    <button type="button" data-remove>移除</button></div>
    <details><summary>参数模板</summary><textarea spellcheck="false" aria-label="参数 JSON">${h(JSON.stringify(m.params, null, 2))}</textarea></details>
  </fieldset>`;
}
/** 检查技术类型和 JSON 参数。用户修复错误前保留表单内容，不写部分值。 */
function readMethods(form) {
    return Array.from(form.querySelectorAll("fieldset[data-mid]"), row => {
        const title = row.querySelector("input[name=methodName]").value.trim();
        const tech = row.querySelector("select").value;
        let params;
        try {
            params = JSON.parse(row.querySelector("textarea").value);
        }
        catch (error) {
            row.querySelector("details").open = true;
            throw new Error(`${title} 参数格式错误。${String(error)}`);
        }
        return { id: row.dataset.mid, name: title, tech, params };
    });
}
/** 打开独立的对象编辑器。取消、Esc 或校验失败均不改变站点字典；保存后让调用页按当前路由刷新。 */
export function editEntry(c, id) {
    const current = c.lib.entries.find(item => item.id === id);
    if (!current)
        return;
    const item = structuredClone(current);
    const dialog = document.createElement("dialog");
    dialog.className = "sd-editor";
    const action = item.kind === "action";
    dialog.innerHTML = `<form>
    <div class="sd-flex"><h2>编辑${action ? "动作" : "步骤"} · ${h(item.name)}</h2><button type="button" data-close aria-label="关闭">×</button></div>
    <p class="quiet">${h(siteTitle(c.site))}　仅保存在此浏览器，其他对象的设置独立。</p>
    <label>名称<input name="title" value="${h(item.name)}" maxlength="48" required></label>
    <h3>多标签</h3><div id="picked" class="sd-tags"></div>
    <div class="sd-flex"><input name="tag" aria-label="添加标签" placeholder="逗号分隔，回车添加"><button type="button" data-add-tag>添加标签</button></div>
    <div id="available"></div>
    <div class="sd-flex"><h3>可选方法</h3><button type="button" data-add-method>＋ 添加方法</button></div>
    <p class="quiet">单选设为默认。参数使用 JSON 对象，不填写密钥或个人信息。</p>
    ${action ? `<label class="sd-flex"><input type="radio" name="primary" value="" ${!item.primary ? "checked" : ""}>逐步指定，使用各步骤自己的方法</label>` : ""}
    <div id="candidates">${item.methods.map(m => methodRow(m, item.primary)).join("")}</div>
    <label>前置不足时的处理方式<input name="remedy" value="${h(item.remedy)}" maxlength="180"></label>
    <footer><span role="alert"></span><button data-close type="button">取消</button><button type="submit" class="primary">保存字典</button></footer>
  </form>`;
    c.root.append(dialog);
    const form = dialog.querySelector("form");
    const tag = form.querySelector("[name=tag]");
    const list = form.querySelector("#candidates");
    const error = form.querySelector("[role=alert]");
    const pool = new Set(c.lib.entries.flatMap(e => e.tags));
    /** 刷新本对象的已选标签和可复用词汇，删除关联不会修改其他对象。 */
    function repaint() {
        form.querySelector("#picked").innerHTML = item.tags.map(t => `<button type="button" data-tag="${h(t)}">${h(t)} ×</button>`).join("");
        form.querySelector("#available").innerHTML = Array.from(pool).filter(t => !item.tags.includes(t))
            .map(t => `<button type="button" data-tag="${h(t)}">＋ ${h(t)}</button>`).join("");
    }
    /** 将待输入的中文、英文逗号或换行分隔的标签写入临时副本并去重。 */
    function commitTags() {
        const add = tag.value.split(/[,，、;|\n；]+/u).map(t => t.trim()).filter(Boolean);
        item.tags = Array.from(new Set([...item.tags, ...add]));
        add.forEach(t => pool.add(t));
        tag.value = "";
        repaint();
    }
    tag.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        commitTags();
    } });
    form.addEventListener("click", event => {
        const b = event.target instanceof Element && event.target.closest("button");
        if (!b)
            return;
        if (b.hasAttribute("data-close"))
            return dialog.close();
        if (b.dataset.tag) {
            const t = b.dataset.tag;
            item.tags = item.tags.includes(t) ? item.tags.filter(x => x !== t) : [...item.tags, t];
            repaint();
        }
        if (b.hasAttribute("data-add-tag"))
            commitTags();
        if (b.hasAttribute("data-remove"))
            b.closest("fieldset")?.remove();
        if (b.hasAttribute("data-add-method")) {
            list.insertAdjacentHTML("beforeend", methodRow(method("DOM", ""), ""));
            list.querySelector("fieldset:last-child [name=methodName]")?.focus();
        }
    });
    form.addEventListener("change", event => {
        const input = event.target;
        if (!(input instanceof HTMLSelectElement))
            return;
        const field = input.closest("fieldset");
        const area = field.querySelector("textarea");
        const original = item.methods.find(m => m.id === field.dataset.mid);
        const previous = (field.dataset.tech ?? original?.tech ?? "DOM");
        const next = input.value;
        // 只自动更换未编辑的空白模板；自定义参数保留以免切换技术时丢失。
        if (area.value === JSON.stringify(method(previous, "").params, null, 2))
            area.value = JSON.stringify(method(next, "").params, null, 2);
        else
            field.querySelector("details").open = true;
        field.dataset.tech = next;
    });
    form.addEventListener("submit", event => {
        event.preventDefault();
        try {
            const data = new FormData(form);
            commitTags();
            item.name = String(data.get("title")).trim();
            item.remedy = String(data.get("remedy")).trim();
            item.methods = readMethods(form);
            const primary = data.get("primary");
            if (primary === null)
                throw new Error("请先指定默认方法。");
            item.primary = String(primary);
            validate(item);
            // 逐步指定和整体方法之间可以往返切换，收起的步骤也可能被草稿引用。
            const used = Object.entries(c.lib.draft?.choices ?? {}).filter(([path]) => path.split("/").at(-1) === id);
            if (used.some(([, mid]) => mid && !item.methods.some(m => m.id === mid))) {
                throw new Error("草稿正在使用该方法，请先在草稿中更换方法并保存。");
            }
            if (c.lib.entries.some(e => e.id !== id && e.kind === item.kind && e.name === item.name))
                throw new Error("同类对象名称已存在。");
            c.save({ ...c.lib, entries: c.lib.entries.map(e => e.id === id ? item : e) });
            dialog.close();
            c.go({});
        }
        catch (e) {
            error.textContent = e instanceof Error ? e.message : String(e);
        }
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    repaint();
    dialog.showModal();
}
