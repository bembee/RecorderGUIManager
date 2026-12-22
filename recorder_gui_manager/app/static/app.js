(() => {
    "use strict";

    const NO_DEVICE_ID = "__no_device__";
    const RULE_SECTIONS = ["exclude", "include"];
    const RULE_LIST_KEYS = ["domains", "entity_globs", "entities", "event_types"];
    const YAML_TOP_KEYS = ["db_url", "purge_keep_days", "commit_interval", "auto_purge", "auto_repack"];
    const TAGGED_SCALAR_RE = /^![a-zA-Z0-9_-]+\s+\S.*$/;
    const MAX_GLOB_CACHE_SIZE = 500;
    const CLOSABLE_MODAL_IDS = new Set([
        "codeModal",
        "purgeModal",
        "backupsModal"
    ]);

    const loadedTranslations = {};
    const globRegexCache = new Map();

    const state = {
        lang: getStoredPreference("rm_lang") || "en",
        appState: null,
        config: null,
        activeRuleMode: "exclude",
        expandedDevices: new Set(),
        selectedPurgeEntities: new Set(),
        pendingPurgeEntities: [],
        entityMap: new Map(),
        deviceEntitiesMap: new Map(),
        dirty: false,
        suppressFirstRunModal: false,
        isStopped: false,
        loadRequestId: 0,
        toastTimer: null,
        delayedReloadTimer: null,
        heartbeatTimer: null,
        confirmResolver: null,
        modalStack: [],
        backdropMouseDownId: null,
        lastSelectedEntityId: null,
        lastSavedConfig: null,
        quickFilter: "none", // "none" | "top10" | "over10k" | "cleanup"
        globPreviewMatches: [],
        codeModalConfirmHandler: null,
        lastLoadedTs: null,
    };

    const $ = (id) => document.getElementById(id);

    function debounce(fn, delayMs = 150) {
        let timer = null;
        return (...args) => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                fn(...args);
            }, delayMs);
        };
    }

    function showElement(id, visible) {
        const el = $(id);
        if (el) el.classList.toggle("hidden", !visible);
    }

    function hideElement(id) {
        showElement(id, false);
    }

    function cloneData(value) {
        if (typeof structuredClone === "function") {
            return structuredClone(value);
        }
        return JSON.parse(JSON.stringify(value));
    }

    function clampInt(value, min, max, fallback = min) {
        const str = String(value ?? "").trim();
        if (str === "") return fallback;
        const num = Number(str);
        if (!Number.isFinite(num)) return fallback;
        return Math.min(max, Math.max(min, Math.trunc(num)));
    }

    function getStoredPreference(key) {
        try {
            return localStorage.getItem(key);
        } catch (exc) {
            console.warn(`Could not read preference "${key}":`, exc);
            return null;
        }
    }

    function storePreference(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch (exc) {
            console.warn(`Could not save preference "${key}":`, exc);
        }
    }

    function escapeHtml(str) {
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function formatNumber(num) {
        const val = Number(num || 0);
        try {
            return val.toLocaleString(getActiveLocale());
        } catch (_) {
            return val.toLocaleString("en-US");
        }
    }

    function formatBytes(bytes) {
        const value = Number(bytes);
        if (!Number.isFinite(value) || value <= 0) return "0 B";
        const units = ["B", "KB", "MB", "GB", "TB"];
        const exponent = Math.max(
            0,
            Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
        );
        const scaled = value / Math.pow(1024, exponent);
        const formatted = exponent === 0 ? String(Math.round(scaled)) : scaled.toFixed(scaled >= 100 ? 0 : 1);
        return `${formatted} ${units[exponent]}`;
    }

    function getGlobRegex(pattern) {
        const normalized = String(pattern ?? "").toLowerCase();
        const cached = globRegexCache.get(normalized);
        if (cached) return cached;

        const collapsed = normalized.replace(/\*+/g, "*");
        const escaped = collapsed
            .replace(/[.+^${}()|[\]\\]/g, "\\$&")
            .replace(/\*/g, ".*")
            .replace(/\?/g, ".");
        const regex = new RegExp(`^${escaped}$`, "i");

        if (globRegexCache.size >= MAX_GLOB_CACHE_SIZE) {
            const oldestKey = globRegexCache.keys().next().value;
            globRegexCache.delete(oldestKey);
        }
        globRegexCache.set(normalized, regex);
        return regex;
    }

    async function apiRequest(url, options = {}) {
        const isGet = !options.method || options.method.toUpperCase() === "GET";
        const fetchOptions = isGet && !options.cache ? { ...options, cache: "no-store" } : options;
        const resp = await fetch(url, fetchOptions);
        const data = await resp.json().catch(() => ({}));
        return { ok: resp.ok, status: resp.status, data };
    }

    function getApiErrorMessage(data, fallbackKey = "errActionFailed") {
        const base = t(fallbackKey);
        const detail = data && typeof data.detail === "string" ? data.detail.trim() : "";
        return detail ? `${base} (${detail})` : base;
    }

    function showToast(msg, type = "info") {
        const el = $("toast");
        if (!el) return;
        const isError = type === "error";
        el.textContent = msg;
        el.classList.toggle("error", isError);
        el.setAttribute("role", isError ? "alert" : "status");
        el.setAttribute("aria-live", isError ? "assertive" : "polite");
        el.classList.add("show");

        if (state.toastTimer) clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(() => {
            state.toastTimer = null;
            el.classList.remove("show");
        }, 3800);
    }

    function getFocusableElements(container) {
        return Array.from(
            container.querySelectorAll(
                'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
        ).filter((el) => el.offsetParent !== null);
    }

    function openModal(id) {
        const modalEl = $(id);
        if (!modalEl) return;

        const alreadyOpen = state.modalStack.some((entry) => entry.id === id);
        if (!alreadyOpen) {
            const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            state.modalStack.push({ id, opener });
            modalEl.classList.add("open");
        }

        const preferredFocus = modalEl.querySelector("[data-initial-focus]") || getFocusableElements(modalEl)[0];
        if (preferredFocus) {
            preferredFocus.focus({ preventScroll: true });
        } else {
            const dialogBox = modalEl.querySelector(".modal");
            if (dialogBox) {
                dialogBox.setAttribute("tabindex", "-1");
                dialogBox.focus({ preventScroll: true });
            }
        }
    }

    function closeModal(id) {
        const modalEl = $(id);
        if (!modalEl) return;

        modalEl.classList.remove("open");
        if (id === "purgeModal") {
            state.pendingPurgeEntities = [];
        }

        const idx = state.modalStack.findIndex((entry) => entry.id === id);
        if (idx === -1) return;

        const [closed] = state.modalStack.splice(idx, 1);
        const top = state.modalStack[state.modalStack.length - 1];
        const canRestore =
            closed.opener &&
            closed.opener.isConnected &&
            (!top || $(top.id)?.contains(closed.opener));

        if (canRestore) {
            closed.opener.focus({ preventScroll: true });
        }
    }

    function showConfirmModal({
        title,
        message,
        confirmLabel,
        confirmClass = "primary",
        titleColorClass = ""
    }) {
        if (state.confirmResolver) {
            state.confirmResolver(false);
            state.confirmResolver = null;
        }

        const titleEl = $("confirmDialogTitle");
        titleEl.textContent = title;
        titleEl.className = titleColorClass;

        $("confirmDialogMessage").textContent = message;

        const okBtn = $("confirmDialogOkBtn");
        okBtn.textContent = confirmLabel;
        okBtn.className = confirmClass;

        openModal("confirmDialogModal");
        return new Promise((resolve) => {
            state.confirmResolver = resolve;
        });
    }

    function resolveConfirmModal(result) {
        closeModal("confirmDialogModal");
        if (state.confirmResolver) {
            const resolve = state.confirmResolver;
            state.confirmResolver = null;
            resolve(Boolean(result));
        }
    }

    async function confirmDiscardIfDirty() {
        if (!state.dirty) return true;
        return showConfirmModal({
            title: t("discardChangesTitle"),
            message: t("confirmDiscardChanges"),
            confirmLabel: t("discardChangesBtn"),
            confirmClass: "danger",
            titleColorClass: "text-danger"
        });
    }

    function t(key, vars = {}) {
        const dict = loadedTranslations[state.lang] || loadedTranslations.en || {};
        const template =
            dict[key] !== undefined ? dict[key] :
                key;

        return String(template).replace(/\{(\w+)\}/g, (match, k) =>
            Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : match
        );
    }

    async function fetchLocaleData(code) {
        if (loadedTranslations[code]) return loadedTranslations[code];
        const resp = await fetch(`locales/${encodeURIComponent(code)}.json`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`Failed to load locale: ${code}`);
        const data = await resp.json();
        loadedTranslations[code] = data;
        return data;
    }

    async function initLocales() {
        const sel = $("langSelect");
        let locales = [
            { code: "en", name: "English" },
            { code: "hu", name: "Magyar" }
        ];

        try {
            const { ok, data } = await apiRequest("api/locales");
            if (ok && Array.isArray(data.locales) && data.locales.length > 0) {
                locales = data.locales;
            }
        } catch (_) { }

        sel.innerHTML = "";
        for (const item of locales) {
            const opt = document.createElement("option");
            opt.value = item.code;
            opt.textContent = item.name;
            sel.appendChild(opt);
        }

        if (!locales.some((l) => l.code === state.lang)) {
            state.lang = locales[0].code;
        }
        sel.value = state.lang;

        try {
            await fetchLocaleData("en");
        } catch (_) { }
        if (state.lang !== "en") {
            try {
                await fetchLocaleData(state.lang);
            } catch (_) { }
        }
        applyTranslations();
    }

    function applyTranslations() {
        document.documentElement.lang = state.lang;
        document.querySelectorAll("[data-i18n]").forEach((el) => {
            el.textContent = t(el.getAttribute("data-i18n"));
        });
        document.querySelectorAll("[data-i18n-html]").forEach((el) => {
            el.innerHTML = t(el.getAttribute("data-i18n-html"));
        });
        document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
            el.placeholder = t(el.getAttribute("data-i18n-placeholder"));
        });
        document.querySelectorAll("[data-i18n-title]").forEach((el) => {
            el.title = t(el.getAttribute("data-i18n-title"));
        });

        const isDark = document.body.classList.contains("dark");
        $("themeBtn").textContent = isDark ? t("themeLight") : t("themeDark");
        $("saveBtn").textContent = state.dirty ? t("saveBtnDirty") : t("saveBtn");

        applyModeLabels();
        updateGlobPreview();
    }

    function applyModeLabels() {
        const isInclude = state.activeRuleMode === "include";
        showElement("includeBanner", isInclude);
        $("globCardTitleEl").textContent = isInclude ? t("globCardTitleInclude") : t("globCardTitle");
        $("generalCardTitleEl").textContent = isInclude ? t("generalCardTitleInclude") : t("generalCardTitle");
        $("modeToggleBtn").textContent = isInclude ? t("switchToExcludeBtn") : t("switchToIncludeBtn");
        $("domainRuleBtn").textContent = isInclude ? t("includeDomainBtn") : t("excludeDomainBtn");
        $("eventRuleBtn").textContent = isInclude ? t("includeEventBtn") : t("excludeEventBtn");
        $("purgeAlsoExcludeLabelEl").textContent = isInclude
            ? t("purgeAlsoExcludeIncludeModeLabel")
            : t("purgeAlsoExcludeLabel");
    }

    async function setLanguage(lang) {
        const sel = $("langSelect");
        try {
            await fetchLocaleData(lang);
        } catch (exc) {
            console.error("Failed to switch language:", exc);
            sel.value = state.lang;
            showToast(t("errActionFailed"), "error");
            return;
        }
        state.lang = lang;
        storePreference("rm_lang", lang);
        applyTranslations();
        if (state.appState) {
            updateStatsBar();
            populateDomainDropdowns();
            renderAllConfigViews();
        }
    }

    function toggleTheme() {
        const isDark = document.body.classList.toggle("dark");
        storePreference("rm_theme", isDark ? "dark" : "light");
        applyTranslations();
    }

    if (getStoredPreference("rm_theme") === "dark") {
        document.body.classList.add("dark");
    }

    function ensureRuleSections() {
        if (!state.config) return;
        state.config.auto_purge = state.config.auto_purge !== false;
        state.config.auto_repack = state.config.auto_repack !== false;
        for (const secName of RULE_SECTIONS) {
            const sec = (state.config[secName] && typeof state.config[secName] === "object")
                ? state.config[secName]
                : {};
            for (const key of RULE_LIST_KEYS) {
                sec[key] = Array.isArray(sec[key]) ? sec[key] : [];
            }
            state.config[secName] = sec;
        }
    }

    function getActiveSection() {
        ensureRuleSections();
        return state.config[state.activeRuleMode];
    }

    function emptyRuleSection() {
        return { domains: [], entity_globs: [], entities: [], event_types: [] };
    }

    function hasAnyRuleInSection(secName) {
        const sec = state.config?.[secName];
        if (!sec) return false;
        return RULE_LIST_KEYS.some((key) => Array.isArray(sec[key]) && sec[key].length > 0);
    }

    function hasActiveIncludeRules() {
        return hasAnyRuleInSection("include");
    }

    function buildRuleSets() {
        if (!state.config) {
            return {
                hasConfig: false,
                isIncludeMode: false,
                exclDomains: new Set(),
                exclEntities: new Set(),
                exclGlobs: [],
                incDomains: new Set(),
                incEntities: new Set(),
                incGlobs: []
            };
        }
        ensureRuleSections();
        const excl = state.config.exclude;
        const inc = state.config.include;
        return {
            hasConfig: true,
            isIncludeMode: state.activeRuleMode === "include" || hasActiveIncludeRules(),
            exclDomains: new Set(excl.domains),
            exclEntities: new Set(excl.entities),
            exclGlobs: excl.entity_globs.map(getGlobRegex),
            incDomains: new Set(inc.domains),
            incEntities: new Set(inc.entities),
            incGlobs: inc.entity_globs.map(getGlobRegex)
        };
    }

    function evaluateRecording(entity, ruleSets) {
        if (!ruleSets.hasConfig) {
            return { recorded: true, badgeKey: "badgeRecorded", badgeClass: "ok", rowClass: "", direct: false };
        }

        const { isIncludeMode, exclDomains, exclEntities, exclGlobs, incDomains, incEntities, incGlobs } = ruleSets;
        const id = entity.entity_id;

        if (exclDomains.has(entity.domain)) {
            return {
                recorded: false,
                badgeKey: "badgeExclDomain",
                badgeClass: "glob",
                rowClass: "glob-excluded",
                direct: isIncludeMode ? incEntities.has(id) : false
            };
        }
        if (exclEntities.has(id)) {
            return {
                recorded: false,
                badgeKey: "badgeExclEntity",
                badgeClass: "excl",
                rowClass: "excluded",
                direct: true
            };
        }
        if (exclGlobs.some((rx) => rx.test(id))) {
            return {
                recorded: false,
                badgeKey: "badgeExclGlob",
                badgeClass: "glob",
                rowClass: "glob-excluded",
                direct: isIncludeMode ? incEntities.has(id) : false
            };
        }

        if (isIncludeMode) {
            const directInc = incEntities.has(id);
            if (incDomains.has(entity.domain)) {
                return { recorded: true, badgeKey: "badgeInclDomain", badgeClass: "ok", rowClass: "", direct: directInc };
            }
            if (directInc) {
                return { recorded: true, badgeKey: "badgeInclEntity", badgeClass: "ok", rowClass: "", direct: true };
            }
            if (incGlobs.some((rx) => rx.test(id))) {
                return { recorded: true, badgeKey: "badgeInclGlob", badgeClass: "ok", rowClass: "", direct: directInc };
            }
            return { recorded: false, badgeKey: "badgeNotIncluded", badgeClass: "glob", rowClass: "glob-excluded", direct: false };
        }

        return { recorded: true, badgeKey: "badgeRecorded", badgeClass: "ok", rowClass: "", direct: false };
    }

    function isEntityExcludedInDraft(entityId, ruleSets) {
        if (!state.config) return false;
        const entity = state.entityMap.get(entityId);
        if (!entity) {
            return ruleSets.exclEntities.has(entityId);
        }
        return !evaluateRecording(entity, ruleSets).recorded;
    }

    function markDirty() {
        const wasDirty = state.dirty;
        state.dirty = true;
        const btn = $("saveBtn");
        btn.classList.remove("primary");
        if (!wasDirty) {
            btn.classList.remove("unsaved");
            void btn.offsetWidth;
        }
        btn.classList.add("unsaved");
        btn.textContent = t("saveBtnDirty");
        showElement("undoChangesBtn", true);
    }

    function clearDirty() {
        state.dirty = false;
        const btn = $("saveBtn");
        btn.classList.remove("unsaved");
        btn.classList.add("primary");
        btn.textContent = t("saveBtn");
        showElement("undoChangesBtn", false);
    }

    function undoUnsavedChanges() {
        if (!state.dirty || !state.lastSavedConfig) return;
        state.config = cloneData(state.lastSavedConfig);
        ensureRuleSections();
        state.activeRuleMode = hasActiveIncludeRules() ? "include" : "exclude";
        clearDirty();
        syncConfigToForm();
        applyModeLabels();
        populateDomainDropdowns();
        renderAllConfigViews();
        showToast(t("toastChangesReverted"));
    }

    function syncConfigToForm() {
        if (!state.config) return;
        ensureRuleSections();
        $("purgeKeepDays").value = String(state.config.purge_keep_days ?? 10);
        $("commitInterval").value =
            state.config.commit_interval !== undefined && state.config.commit_interval !== null
                ? String(state.config.commit_interval)
                : "";
        $("autoPurgeCheck").checked = state.config.auto_purge !== false;
        $("autoRepackCheck").checked = state.config.auto_repack !== false;
    }

    function updateGeneral() {
        if (!state.config) return;

        let changed = false;

        const prevDays = clampInt(state.config.purge_keep_days, 1, 3650, 10);
        const days = clampInt($("purgeKeepDays").value, 1, 3650, prevDays);
        $("purgeKeepDays").value = String(days);
        if (state.config.purge_keep_days !== days) {
            state.config.purge_keep_days = days;
            changed = true;
        }

        const rawCommit = $("commitInterval").value.trim();
        if (rawCommit === "") {
            if (Object.prototype.hasOwnProperty.call(state.config, "commit_interval")) {
                delete state.config.commit_interval;
                changed = true;
            }
        } else {
            const prevCommit = clampInt(state.config.commit_interval, 0, 3600, 1);
            const interval = clampInt(rawCommit, 0, 3600, prevCommit);
            $("commitInterval").value = String(interval);
            if (state.config.commit_interval !== interval) {
                state.config.commit_interval = interval;
                changed = true;
            }
        }

        const autoPurge = $("autoPurgeCheck").checked;
        if (state.config.auto_purge !== autoPurge) {
            state.config.auto_purge = autoPurge;
            changed = true;
        }

        const autoRepack = $("autoRepackCheck").checked;
        if (state.config.auto_repack !== autoRepack) {
            state.config.auto_repack = autoRepack;
            changed = true;
        }

        if (changed) markDirty();
    }

    async function switchRuleMode(targetMode) {
        if (!state.config || targetMode === state.activeRuleMode) return;
        ensureRuleSections();

        const otherMode = targetMode === "include" ? "exclude" : "include";
        if (hasAnyRuleInSection(otherMode)) {
            const isToInclude = targetMode === "include";
            const confirmed = await showConfirmModal({
                title: t(isToInclude ? "switchToIncludeBtn" : "switchToExcludeBtn"),
                message: t(isToInclude ? "confirmSwitchToInclude" : "confirmSwitchToExclude"),
                confirmLabel: t(isToInclude ? "switchToIncludeBtn" : "switchToExcludeBtn"),
                confirmClass: "warning",
                titleColorClass: "text-warning"
            });
            if (!confirmed) return;
        }

        state.config[otherMode] = emptyRuleSection();
        state.activeRuleMode = targetMode;
        markDirty();
        applyModeLabels();
        populateDomainDropdowns();
        renderAllConfigViews();
    }

    function toggleRuleMode() {
        switchRuleMode(state.activeRuleMode === "include" ? "exclude" : "include");
    }

    function addRuleItem(listKey, value, onAfterAdd) {
        if (!state.config || !value) return;
        const list = getActiveSection()[listKey];
        if (!list.includes(value)) {
            list.push(value);
            markDirty();
            onAfterAdd();
        }
    }

    function removeRuleItem(listKey, value, onAfterRemove) {
        if (!state.config) return;
        const sec = getActiveSection();
        const next = sec[listKey].filter((item) => item !== value);
        if (next.length !== sec[listKey].length) {
            sec[listKey] = next;
            markDirty();
            onAfterRemove();
        }
    }

    function renderChipList(containerId, items, onRemove, extraLabelFn = null, onMetaClick = null) {
        const container = $(containerId);
        container.innerHTML = "";
        for (const item of items) {
            const chip = document.createElement("span");
            chip.className = "chip";

            const codeEl = document.createElement("code");
            codeEl.textContent = item;
            chip.appendChild(codeEl);

            if (extraLabelFn) {
                if (onMetaClick) {
                    const metaBtn = document.createElement("button");
                    metaBtn.type = "button";
                    metaBtn.className = "chip-match-btn";
                    metaBtn.textContent = `(${extraLabelFn(item)})`;
                    metaBtn.title = t("globShowMatchesBtn");
                    metaBtn.addEventListener("click", () => onMetaClick(item));
                    chip.appendChild(metaBtn);
                } else {
                    const metaSpan = document.createElement("span");
                    metaSpan.className = "chip-meta";
                    metaSpan.textContent = `(${extraLabelFn(item)})`;
                    chip.appendChild(metaSpan);
                }
            }

            const removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.className = "chip-remove";
            removeBtn.setAttribute("aria-label", `Remove ${item}`);
            removeBtn.textContent = "×";
            removeBtn.addEventListener("click", () => onRemove(item));
            chip.appendChild(removeBtn);

            container.appendChild(chip);
        }
    }

    function validateGlobPattern(val) {
        const warnings = [];
        if (/\s/.test(val)) {
            warnings.push(t("globWarnSpace"));
        }
        const dotIdx = val.indexOf(".");
        if (dotIdx === -1 && !val.startsWith("*")) {
            warnings.push(t("globWarnNoDot"));
        } else if (dotIdx > 0) {
            const domainPart = val.slice(0, dotIdx);
            const hasWildcardInDomain = domainPart.includes("*") || domainPart.includes("?");
            const knownDomains = state.appState?.domains || [];
            if (!hasWildcardInDomain && knownDomains.length > 0 && !knownDomains.includes(domainPart)) {
                warnings.push(t("globWarnUnknownDomain", { domain: domainPart }));
            }
        }
        if (!val.includes("*") && !val.includes("?")) {
            warnings.push(t("globNoWildcardHint"));
        }
        return warnings;
    }

    function updateGlobPreview() {
        const previewEl = $("globLivePreview");
        const inp = $("globInput");
        if (!previewEl || !inp) return;
        const val = inp.value.trim().toLowerCase();
        if (!val || !state.appState) {
            state.globPreviewMatches = [];
            previewEl.textContent = "";
            return;
        }

        const rx = getGlobRegex(val);
        const entities = state.appState.entities || [];
        const matches = [];
        for (const entity of entities) {
            if (rx.test(entity.entity_id)) matches.push(entity.entity_id);
        }
        state.globPreviewMatches = matches;

        const matchText = escapeHtml(t("globLiveMatchCount", { count: formatNumber(matches.length) }));
        const dryRunBtn = matches.length > 0
            ? ` <button type="button" class="link-btn" id="globDryRunBtn">${escapeHtml(t("globShowMatchesBtn"))}</button>`
            : "";
        const warnings = validateGlobPattern(val);
        const hintHtml = warnings.length > 0
            ? `<span class="hint">${escapeHtml(warnings.join(" • "))}</span>`
            : "";

        previewEl.innerHTML = `${matchText}${dryRunBtn}${hintHtml}`;
        const btn = $("globDryRunBtn");
        if (btn) btn.addEventListener("click", showGlobDryRun);
    }

    function showGlobDryRun() {
        const val = $("globInput")?.value.trim().toLowerCase() || "";
        const matches = state.globPreviewMatches || [];
        if (matches.length === 0) return;
        openCodeModal({
            title: t("globDryRunTitle", { pattern: val }),
            intro: t("globDryRunIntro", { count: formatNumber(matches.length) }),
            content: matches.join("\n")
        });
    }

    function showGlobDryRunForPattern(pattern) {
        if (!state.appState) return;
        const rx = getGlobRegex(pattern);
        const matches = (state.appState.entities || [])
            .map((e) => e.entity_id)
            .filter((id) => rx.test(id));
        openCodeModal({
            title: t("globDryRunTitle", { pattern }),
            intro: t("globDryRunIntro", { count: formatNumber(matches.length) }),
            content: matches.length > 0 ? matches.join("\n") : t("noResults")
        });
    }

    function getActiveLocale() {
        const dict = loadedTranslations[state.lang] || loadedTranslations.en || {};
        return dict._locale || state.lang || undefined;
    }

    function renderGlobs() {
        if (!state.appState || !state.config) return;
        const entities = state.appState.entities || [];
        renderChipList("globList", getActiveSection().entity_globs, removeGlob, (pattern) => {
            const rx = getGlobRegex(pattern);
            let matchCount = 0;
            for (const entity of entities) {
                if (rx.test(entity.entity_id)) matchCount += 1;
            }
            return t("globCount", { count: formatNumber(matchCount) });
        },
            showGlobDryRunForPattern
        );
    }

    function addGlob() {
        const inp = $("globInput");
        addRuleItem("entity_globs", inp.value.trim().toLowerCase(), () => {
            renderGlobs();
            renderEntities();
        });
        inp.value = "";
        updateGlobPreview();
    }

    function removeGlob(val) {
        removeRuleItem("entity_globs", val, () => {
            renderGlobs();
            renderEntities();
        });
    }

    function setQuickFilter(mode) {
        const next = state.quickFilter === mode ? "none" : mode;
        state.quickFilter = next;

        document.querySelectorAll("[data-quick-filter]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.quickFilter === next);
        });

        if (next === "top10") {
            $("viewMode").value = "flat";
            $("sortMode").value = "records_desc";
            onViewModeChange();
            return;
        }
        renderEntities();
    }

    function renderDomains() {
        if (!state.config) return;
        renderChipList("domainList", getActiveSection().domains, removeDomainRule);
    }

    function addDomainRule() {
        const sel = $("domainRuleSelect");
        addRuleItem("domains", sel.value, () => {
            renderDomains();
            renderEntities();
        });
        sel.value = "";
    }

    function removeDomainRule(val) {
        removeRuleItem("domains", val, () => {
            renderDomains();
            renderEntities();
        });
    }

    function renderEventTypes() {
        if (!state.config) return;
        renderChipList("eventTypeList", getActiveSection().event_types, removeEventTypeRule);
    }

    function addEventTypeRule() {
        const inp = $("eventTypeInput");
        addRuleItem("event_types", inp.value.trim(), renderEventTypes);
        inp.value = "";
    }

    function removeEventTypeRule(val) {
        removeRuleItem("event_types", val, renderEventTypes);
    }

    function renderAllConfigViews() {
        renderGlobs();
        renderDomains();
        renderEventTypes();
        renderEntities();
    }

    function rebuildEntityIndexes(entities) {
        state.entityMap = new Map();
        state.deviceEntitiesMap = new Map();
        for (const entity of entities) {
            state.entityMap.set(entity.entity_id, entity);
            let groupList = state.deviceEntitiesMap.get(entity.device_id);
            if (!groupList) {
                groupList = [];
                state.deviceEntitiesMap.set(entity.device_id, groupList);
            }
            groupList.push(entity);
        }
    }

    function formatReclaimableHint(dbStats) {
        const reclaim = Number(dbStats?.reclaimable_mb || 0);
        return reclaim >= 0.5 ? ` (${t("reclaimableHint", { size: reclaim })})` : "";
    }

    function updateStatsBar() {
        if (!state.appState) return;
        const db = state.appState.db_stats || {};
        const entitiesCount = (state.appState.entities || []).length;
        const walMb = Number(db.wal_size_mb || 0);
        const baseText = walMb > 0
            ? t("statsBarWithWal", {
                entities: formatNumber(entitiesCount),
                size: db.db_file_mb ?? db.db_size_mb ?? 0,
                wal: walMb,
                records: formatNumber(db.total_records)
            })
            : t("statsBar", {
                entities: formatNumber(entitiesCount),
                size: db.db_size_mb ?? 0,
                records: formatNumber(db.total_records)
            });

        let updatedText = "";
        if (state.lastLoadedTs) {
            const dict = loadedTranslations[state.lang] || loadedTranslations.en || {};
            const loc = dict._locale || state.lang || undefined;
            const tsStr = state.lastLoadedTs.toLocaleString(loc);
            updatedText = ` | ${t("lastRefreshedLabel", { date: tsStr })}`;
        }

        $("statsBar").textContent = baseText + formatReclaimableHint(db) + updatedText;
    }

    function populateDomainDropdowns() {
        if (!state.appState) return;
        const domains = Array.isArray(state.appState.domains) ? state.appState.domains : [];
        const domainFilter = $("domainFilter");
        const domainRuleSel = $("domainRuleSelect");
        const prevFilter = domainFilter.value;
        const prevRule = domainRuleSel.value;

        const defaultOptionKey = state.activeRuleMode === "include"
            ? "selectDomainIncludeDefault"
            : "selectDomainDefault";
        const optionsHtml = domains
            .map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`)
            .join("");

        domainFilter.innerHTML = `<option value="">${escapeHtml(t("allDomainsOption"))}</option>${optionsHtml}`;
        domainRuleSel.innerHTML = `<option value="">${escapeHtml(t(defaultOptionKey))}</option>${optionsHtml}`;

        if (domains.includes(prevFilter)) domainFilter.value = prevFilter;
        if (domains.includes(prevRule)) domainRuleSel.value = prevRule;
    }

    function scheduleReloadState(delayMs) {
        if (state.isStopped) return;
        if (state.delayedReloadTimer) {
            clearTimeout(state.delayedReloadTimer);
        }
        state.delayedReloadTimer = setTimeout(() => {
            state.delayedReloadTimer = null;
            if (!state.isStopped) {
                loadState({ preserveUnsavedConfig: true });
            }
        }, delayMs);
    }

    async function loadState({ preserveUnsavedConfig = false } = {}) {
        if (state.isStopped) return false;
        const requestId = ++state.loadRequestId;
        const errDetail = $("loadErrorDetail");
        let data;

        try {
            const resp = await apiRequest("api/state");
            if (requestId !== state.loadRequestId || state.isStopped) return false;
            if (!resp.ok) {
                errDetail.textContent = resp.data.detail || `HTTP ${resp.status}`;
                showElement("errorBanner", true);
                return false;
            }
            data = resp.data;
        } catch (exc) {
            if (requestId !== state.loadRequestId || state.isStopped) return false;
            console.error("Failed to load state:", exc);
            errDetail.textContent = exc instanceof Error ? exc.message : String(exc);
            showElement("errorBanner", true);
            return false;
        }

        hideElement("errorBanner");
        errDetail.textContent = "";

        const normalizedEntities = Array.isArray(data.entities) ? data.entities : [];
        state.appState = {
            ...data,
            entities: normalizedEntities,
            domains: Array.isArray(data.domains) ? data.domains : [],
            foreign_blocks: Array.isArray(data.foreign_blocks) ? data.foreign_blocks : [],
            db_stats: data.db_stats || {}
        };
        rebuildEntityIndexes(normalizedEntities);

        for (const id of Array.from(state.selectedPurgeEntities)) {
            if (!state.entityMap.has(id)) {
                state.selectedPurgeEntities.delete(id);
            }
        }

        const keepDraftConfig = preserveUnsavedConfig && state.dirty && state.config !== null;
        if (!keepDraftConfig) {
            clearDirty();
            state.config = cloneData(state.appState.config || {});
            state.lastSavedConfig = cloneData(state.config);
            ensureRuleSections();
            state.activeRuleMode = hasActiveIncludeRules() ? "include" : "exclude";
            applyModeLabels();
            syncConfigToForm();
        }

        if (state.appState.first_run_required && !state.suppressFirstRunModal) {
            openModal("firstRunModal");
        }

        const showDrift = Boolean(state.appState.drift_detected) && !state.suppressFirstRunModal;
        showElement("driftBanner", showDrift);
        if (showDrift) {
            $("driftCode").textContent = state.appState.foreign_blocks.map((b) => b.raw_yaml).join("\n---\n");
        }
        const showManualBanner = Boolean(state.appState.first_run_required && state.suppressFirstRunModal);
        showElement("manualSetupBanner", showManualBanner);

        state.lastLoadedTs = new Date();
        updateStatsBar();
        populateDomainDropdowns();
        updateGlobPreview();
        renderAllConfigViews();
        return true;
    }

    async function refreshData() {
        if (!(await confirmDiscardIfDirty())) return;
        const btn = $("refreshBtn");
        btn.disabled = true;
        try {
            state.suppressFirstRunModal = false;
            if (await loadState()) {
                showToast(t("toastRefreshed"));
            }
        } finally {
            btn.disabled = false;
        }
    }

    function exportYaml() {
        window.location.href = "api/export";
    }

    async function handleImportYaml(event) {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        if (!(await confirmDiscardIfDirty())) return;

        try {
            const text = await file.text();
            const resp = await fetch("api/import", {
                method: "POST",
                headers: { "Content-Type": "text/plain; charset=utf-8" },
                body: text
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                showToast(getApiErrorMessage(data), "error");
                return;
            }
            showToast(t("toastImportDone"));
            showRestartBanner(false);
            await loadState();
        } catch (exc) {
            console.error("Import error:", exc);
            showToast(t("errActionFailed"), "error");
        }
    }

    async function openBackupsModal() {
        const listEl = $("backupsList");
        if (!listEl) return;
        listEl.innerHTML = `<div class="muted-note">Loading...</div>`;
        openModal("backupsModal");

        try {
            const { ok, data } = await apiRequest("api/backups");
            if (!ok) {
                listEl.innerHTML = `<div class="text-danger">${escapeHtml(getApiErrorMessage(data))}</div>`;
                return;
            }
            const backups = Array.isArray(data.backups) ? data.backups : [];
            if (backups.length === 0) {
                listEl.innerHTML = `<div class="muted-note">${escapeHtml(t("backupsEmpty"))}</div>`;
                return;
            }
            listEl.innerHTML = backups.map((b) => {
                const dt = new Date(Number(b.modified_ts || 0) * 1000).toLocaleString();
                const nameAttr = escapeHtml(b.filename);
                return `
          <div class="backup-item">
            <div class="backup-item-info">
              <div class="backup-item-name">${nameAttr}</div>
              <div class="backup-item-meta">${escapeHtml(dt)} • ${escapeHtml(formatBytes(b.size_bytes))}</div>
            </div>
            <button type="button" class="warning btn-sm" data-action="restore-backup" data-filename="${nameAttr}">
              ${escapeHtml(t("restoreBtn"))}
            </button>
          </div>
        `;
            }).join("");
        } catch (exc) {
            console.error("List backups error:", exc);
            listEl.innerHTML = `<div class="text-danger">${escapeHtml(t("errActionFailed"))}</div>`;
        }
    }

    function parseTimestampMs(rawTs) {
        if (rawTs === null || rawTs === undefined || rawTs === "") return null;
        const num = Number(rawTs);
        const dt = Number.isFinite(num) ? new Date(num * 1000) : new Date(String(rawTs));
        const ms = dt.getTime();
        return Number.isNaN(ms) ? null : ms;
    }

    function formatLastUpdated(rawTs) {
        const ms = parseTimestampMs(rawTs);
        if (ms === null) return "";
        const dt = new Date(ms);
        try {
            return dt.toLocaleString(getActiveLocale());
        } catch (_) {
            return dt.toLocaleString();
        }
    }

    function formatWriteRate(recordCount, firstTs, lastTs) {
        if (!recordCount || recordCount < 2) return "";
        const startMs = parseTimestampMs(firstTs);
        const endMs = parseTimestampMs(lastTs);
        if (startMs === null || endMs === null || endMs <= startMs) return "";

        const hours = Math.max((endMs - startMs) / 3600000, 1);
        const perHour = recordCount / hours;
        if (perHour >= 10) {
            return t("writeRatePerHour", { rate: formatNumber(Math.round(perHour)) });
        }
        const perDay = perHour * 24;
        if (perDay >= 1) {
            return t("writeRatePerDay", { rate: formatNumber(Math.round(perDay)) });
        }
        return t("writeRateLessThanDay");
    }

    async function createManualBackup() {
        const btn = $("createBackupBtn");
        if (btn) btn.disabled = true;
        try {
            const { ok, data } = await apiRequest("api/backups/create", { method: "POST" });
            if (!ok) {
                showToast(getApiErrorMessage(data), "error");
                return;
            }
            showToast(t("toastBackupCreated", { filename: data.filename }));
            await openBackupsModal();
        } catch (exc) {
            console.error("Create backup error:", exc);
            showToast(t("errActionFailed"), "error");
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function restoreBackup(filename) {
        const confirmed = await showConfirmModal({
            title: t("restoreBtn"),
            message: t("confirmRestoreBackup", { filename }),
            confirmLabel: t("restoreBtn"),
            confirmClass: "warning",
            titleColorClass: "text-warning"
        });
        if (!confirmed) return;

        try {
            const { ok, data } = await apiRequest("api/backups/restore", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ filename })
            });
            if (!ok) {
                showToast(getApiErrorMessage(data), "error");
                return;
            }
            closeModal("backupsModal");
            showToast(t("toastBackupRestored", { filename }));
            showRestartBanner(false);
            await loadState();
        } catch (exc) {
            console.error("Restore backup error:", exc);
            showToast(t("errActionFailed"), "error");
        }
    }

    function toggleEntityRule(entityId, checked) {
        if (!state.config) return;
        const list = getActiveSection().entities;
        const idx = list.indexOf(entityId);
        if (checked && idx === -1) list.push(entityId);
        if (!checked && idx !== -1) list.splice(idx, 1);
        if (state.activeRuleMode === "include" && checked) {
            state.config.exclude.entities = state.config.exclude.entities.filter((id) => id !== entityId);
        }
        markDirty();
        renderEntities();
    }

    function toggleDeviceRule(deviceId, enableForAll) {
        if (!state.appState || !state.config) return;
        const devEntities = state.deviceEntitiesMap.get(deviceId) || [];
        if (devEntities.length === 0) return;

        const activeList = getActiveSection().entities;
        const activeSet = new Set(activeList);
        const removeFromExclude = state.activeRuleMode === "include" && enableForAll;
        const idsToUnexclude = new Set();

        for (const entity of devEntities) {
            if (enableForAll && !activeSet.has(entity.entity_id)) {
                activeList.push(entity.entity_id);
                activeSet.add(entity.entity_id);
            } else if (!enableForAll && activeSet.has(entity.entity_id)) {
                activeSet.delete(entity.entity_id);
            }
            if (removeFromExclude) {
                idsToUnexclude.add(entity.entity_id);
            }
        }

        if (!enableForAll) {
            getActiveSection().entities = activeList.filter((id) => activeSet.has(id));
        }
        if (idsToUnexclude.size > 0) {
            state.config.exclude.entities = state.config.exclude.entities.filter((id) => !idsToUnexclude.has(id));
        }

        markDirty();
        renderEntities();
    }

    function togglePurgeSelect(entityId, checked, shiftKey = false) {
        if (shiftKey && state.lastSelectedEntityId && state.lastSelectedEntityId !== entityId) {
            const checkboxes = Array.from(
                document.querySelectorAll('#entitiesContainer input[data-action="purge-select"]')
            );
            const ids = checkboxes.map((cb) => cb.dataset.entityId);
            const startIdx = ids.indexOf(state.lastSelectedEntityId);
            const endIdx = ids.indexOf(entityId);

            if (startIdx !== -1 && endIdx !== -1) {
                const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
                for (let i = from; i <= to; i += 1) {
                    if (checked) state.selectedPurgeEntities.add(ids[i]);
                    else state.selectedPurgeEntities.delete(ids[i]);
                }
                state.lastSelectedEntityId = entityId;
                renderEntities();
                return;
            }
        }

        if (checked) state.selectedPurgeEntities.add(entityId);
        else state.selectedPurgeEntities.delete(entityId);
        state.lastSelectedEntityId = entityId;
        renderEntities();
    }

    function toggleScopePurgeSelect(checked, scopeDeviceId = null) {
        const visible = getFilteredEntities(buildRuleSets());
        for (const { entity } of visible) {
            if (scopeDeviceId !== null && entity.device_id !== scopeDeviceId) continue;
            if (checked) state.selectedPurgeEntities.add(entity.entity_id);
            else state.selectedPurgeEntities.delete(entity.entity_id);
        }
        renderEntities();
    }

    function toggleDeviceExpand(deviceId) {
        if (state.expandedDevices.has(deviceId)) state.expandedDevices.delete(deviceId);
        else state.expandedDevices.add(deviceId);
        renderEntities();
    }

    function expandAllDevices() {
        if (!state.appState) return;
        for (const deviceId of state.deviceEntitiesMap.keys()) {
            state.expandedDevices.add(deviceId);
        }
        renderEntities();
    }

    function collapseAllDevices() {
        state.expandedDevices.clear();
        renderEntities();
    }

    function onViewModeChange() {
        const isGrouped = $("viewMode").value === "grouped";
        showElement("expandAllBtn", isGrouped);
        showElement("collapseAllBtn", isGrouped);
        renderEntities();
    }

    function getHistoryUrl(entityId) {
        return `/history?entity_id=${encodeURIComponent(entityId)}`;
    }

    function getFilteredEntities(ruleSets) {
        if (!state.appState) return [];
        const q = $("searchInput").value.trim().toLowerCase();
        const dom = $("domainFilter").value;
        const status = $("statusFilter").value;
        const sortMode = $("sortMode").value;
        const noDeviceName = t("noDeviceGroupName");

        const entries = [];
        for (const entity of state.appState.entities) {
            if (dom && entity.domain !== dom) continue;
            if (q) {
                const devDisplay = entity.device_id === NO_DEVICE_ID ? noDeviceName : (entity.device_name || "");
                const hay = `${entity.entity_id} ${entity.friendly_name || ""} ${devDisplay}`.toLowerCase();
                if (!hay.includes(q)) continue;
            }

            const evalState = evaluateRecording(entity, ruleSets);
            if (status === "recorded" && !evalState.recorded) continue;
            if (status === "excluded" && evalState.recorded) continue;
            if (status === "direct_excluded" && !evalState.direct) continue;
            if (status === "disabled" && !entity.is_disabled) continue;
            if (status === "unavailable" && !entity.is_unavailable) continue;
            if (status === "orphaned" && !entity.is_orphaned) continue;
            if (state.quickFilter === "over10k" && entity.record_count < 10000) continue;
            if (state.quickFilter === "cleanup" && !(entity.is_orphaned || entity.is_disabled)) continue;

            entries.push({ entity, evalState });
        }

        entries.sort((a, b) => {
            const ea = a.entity;
            const eb = b.entity;
            if (sortMode === "records_desc") {
                if (eb.record_count !== ea.record_count) return eb.record_count - ea.record_count;
                return (eb.disk_bytes || 0) - (ea.disk_bytes || 0);
            }
            if (sortMode === "entity_id") {
                return ea.entity_id.localeCompare(eb.entity_id, state.lang, { sensitivity: "base" });
            }
            const nameA = ea.friendly_name || ea.entity_id;
            const nameB = eb.friendly_name || eb.entity_id;
            const cmp = nameA.localeCompare(nameB, state.lang, { sensitivity: "base" });
            return cmp !== 0 ? cmp : ea.entity_id.localeCompare(eb.entity_id, state.lang, { sensitivity: "base" });
        });

        if (state.quickFilter === "top10") return entries.slice(0, 10);
        return entries;
    }

    function renderDomainSummary(totalBytes) {
        const bar = $("domainSummaryBar");
        if (!bar || !state.appState) return;

        const byDomain = new Map();
        for (const e of state.appState.entities || []) {
            const bytes = e.disk_bytes || 0;
            if (bytes <= 0) continue;
            byDomain.set(e.domain, (byDomain.get(e.domain) || 0) + bytes);
        }

        const sorted = Array.from(byDomain.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8);

        if (sorted.length === 0 || totalBytes <= 0) {
            bar.innerHTML = "";
            bar.classList.add("hidden");
            return;
        }

        const activeDomain = $("domainFilter").value;
        bar.innerHTML = sorted.map(([dom, bytes]) => {
            const pct = ((bytes / totalBytes) * 100).toFixed(1);
            const domAttr = escapeHtml(dom);
            return `
              <button type="button" class="domain-pill ${activeDomain === dom ? "active" : ""}" data-domain-pill="${domAttr}" title="${escapeHtml(formatBytes(bytes))}">
                <span>${domAttr}</span>
                <span class="pill-pct">${pct}%</span>
              </button>
            `;
        }).join("");
        bar.classList.remove("hidden");
    }

    function renderEntityRow(entry, activeEntitySet, totalBytes) {
        const { entity: e, evalState } = entry;
        const isChecked = activeEntitySet.has(e.entity_id);
        const checkboxLabel = state.activeRuleMode === "include"
            ? t("includeCheckboxLabel")
            : t("excludeCheckboxLabel");
        const lastUpdatedStr = formatLastUpdated(e.last_updated_ts);
        const lastUpdatedHtml = lastUpdatedStr
            ? `<div class="entity-last-updated">${escapeHtml(t("lastUpdatedLabel", { date: lastUpdatedStr }))}</div>`
            : "";
        const rateStr = formatWriteRate(e.record_count, e.first_updated_ts, e.last_updated_ts);
        const rateHtml = rateStr
            ? `<div class="pct-inline" title="${escapeHtml(t("writeRateTooltip"))}">${escapeHtml(rateStr)}</div>`
            : "";
        const entityBytes = e.disk_bytes || 0;
        const pct = totalBytes > 0 ? ((entityBytes / totalBytes) * 100).toFixed(1) : "0.0";
        const pctHtml = entityBytes > 0 ? `<span class="pct-inline">(${pct}%)</span>` : "";

        let badgeHtml = `<span class="badge ${evalState.badgeClass}">${escapeHtml(t(evalState.badgeKey))}</span>`;
        if (e.is_disabled) badgeHtml += `<span class="badge disabled">${escapeHtml(t("badgeDisabled"))}</span>`;
        if (e.is_unavailable) badgeHtml += `<span class="badge unavail">${escapeHtml(t("badgeUnavailable"))}</span>`;
        if (e.is_orphaned) badgeHtml += `<span class="badge orphan">${escapeHtml(t("badgeOrphaned"))}</span>`;

        const eidAttr = escapeHtml(e.entity_id);
        const historyHref = escapeHtml(getHistoryUrl(e.entity_id));
        const isSelected = state.selectedPurgeEntities.has(e.entity_id);

        return `
      <tr class="${evalState.rowClass}">
        <td class="select-cell">
          <input type="checkbox" ${isSelected ? "checked" : ""} aria-label="${eidAttr}" data-action="purge-select" data-entity-id="${eidAttr}" />
        </td>
        <td class="entity-cell">
          <a href="${historyHref}" target="_blank" rel="noopener noreferrer" class="entity-link" title="${escapeHtml(t("openHistoryTooltip"))}">
            <span class="name-text">${escapeHtml(e.friendly_name)}</span>
            <span class="ext-icon" aria-hidden="true">↗</span>
          </a>
          <div class="entity-id-sub">
            <code>${eidAttr}</code>
            ${lastUpdatedHtml}
          </div>
        </td>
        <td>${badgeHtml}</td>
        <td class="num-cell"><strong>${formatNumber(e.record_count)}</strong>${rateHtml}</td>
        <td class="num-cell size-cell">${escapeHtml(formatBytes(e.disk_bytes))}${pctHtml}</td>
        <td>
          <label class="inline-check-label">
            <input type="checkbox" ${isChecked ? "checked" : ""} data-action="entity-rule" data-entity-id="${eidAttr}" />
            ${escapeHtml(checkboxLabel)}
          </label>
        </td>
        <td>
          <button type="button" class="danger btn-xs" data-action="open-purge" data-entity-id="${eidAttr}">
            ${escapeHtml(t("purgeBtn"))}
          </button>
        </td>
      </tr>
    `;
    }

    function buildTableHtml(entries, activeEntitySet, scopeDeviceId = null, totalBytes = 0) {
        const allSelected = entries.length > 0 && entries.every((it) => state.selectedPurgeEntities.has(it.entity.entity_id));
        const someSelected = entries.some((it) => state.selectedPurgeEntities.has(it.entity.entity_id));
        const scopeAttr = scopeDeviceId === null ? "" : `data-device-id="${escapeHtml(scopeDeviceId)}"`;
        const ruleColHeader = state.activeRuleMode === "include" ? t("thIncludeYaml") : t("thExcludeYaml");
        const selectAllLabel = escapeHtml(t("selectAllForPurgeTooltip"));

        return `
      <div class="table-wrap">
        <table class="entity-table">
          <colgroup>
            <col class="col-select" />
            <col class="col-entity" />
            <col class="col-status" />
            <col class="col-records" />
            <col class="col-size" />
            <col class="col-exclude" />
            <col class="col-history" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" class="select-cell">
                <input
                  type="checkbox"
                  ${allSelected ? "checked" : ""}
                  data-indeterminate="${someSelected && !allSelected ? "true" : "false"}"
                  title="${selectAllLabel}"
                  aria-label="${selectAllLabel}"
                  data-action="scope-purge-select"
                  ${scopeAttr}
                />
              </th>
              <th scope="col">${escapeHtml(t("thEntity"))}</th>
              <th scope="col">${escapeHtml(t("thStatus"))}</th>
              <th scope="col">${escapeHtml(t("thDbRecords"))}</th>
              <th scope="col">${escapeHtml(t("thDiskSize"))}</th>
              <th scope="col">${escapeHtml(ruleColHeader)}</th>
              <th scope="col">${escapeHtml(t("thHistory"))}</th>
            </tr>
          </thead>
          <tbody>${entries.map((entry) => renderEntityRow(entry, activeEntitySet, totalBytes)).join("")}</tbody>
        </table>
      </div>
    `;
    }

    function applyIndeterminateStates(container) {
        container.querySelectorAll('input[type="checkbox"][data-indeterminate="true"]').forEach((cb) => {
            cb.indeterminate = true;
        });
    }

    function captureFocusDescriptor(container) {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !container.contains(active)) return null;
        const action = active.dataset.action;
        if (!action) return null;
        return {
            action,
            entityId: active.dataset.entityId ?? null,
            deviceId: active.dataset.deviceId ?? null
        };
    }

    function restoreFocusDescriptor(container, descriptor) {
        if (!descriptor) return;
        const candidates = container.querySelectorAll("[data-action]");
        for (const el of candidates) {
            if (
                el.dataset.action === descriptor.action &&
                (el.dataset.entityId ?? null) === descriptor.entityId &&
                (el.dataset.deviceId ?? null) === descriptor.deviceId
            ) {
                el.focus({ preventScroll: true });
                break;
            }
        }
    }

    function renderEntities() {
        if (!state.appState) return;
        const sortMode = $("sortMode").value;
        const viewMode = $("viewMode").value;
        const ruleSets = buildRuleSets();
        const entries = getFilteredEntities(ruleSets);
        const activeEntitySet = new Set(getActiveSection().entities);

        let totalBytes = 0;
        let recordedCount = 0;
        let excludedCount = 0;
        for (const entity of state.appState.entities) {
            totalBytes += entity.disk_bytes || 0;
            if (evaluateRecording(entity, ruleSets).recorded) recordedCount += 1;
            else excludedCount += 1;
        }
        renderDomainSummary(totalBytes);
        $("filterCountLabel").textContent = t("filterResultCountExtended", {
            shown: formatNumber(entries.length),
            total: formatNumber(state.appState.entities.length),
            recorded: formatNumber(recordedCount),
            excluded: formatNumber(excludedCount),
            selected: formatNumber(state.selectedPurgeEntities.size)
        });

        const globalBulkBtn = $("globalBulkPurgeBtn");
        const hasSelected = state.selectedPurgeEntities.size > 0;
        showElement("globalBulkPurgeBtn", hasSelected);
        if (hasSelected) {
            globalBulkBtn.textContent = t("purgeSelectedBtn", { count: formatNumber(state.selectedPurgeEntities.size) });
        }

        const container = $("entitiesContainer");
        const focusDescriptor = captureFocusDescriptor(container);

        if (entries.length === 0) {
            container.innerHTML = `<div class="card empty-card">${escapeHtml(t("noResults"))}</div>`;
            return;
        }

        if (viewMode === "flat") {
            container.innerHTML = `<div class="device-group">${buildTableHtml(entries, activeEntitySet, null, totalBytes)}</div>`;
            applyIndeterminateStates(container);
            restoreFocusDescriptor(container, focusDescriptor);
            return;
        }

        const groups = new Map();
        for (const entry of entries) {
            const e = entry.entity;
            let g = groups.get(e.device_id);
            if (!g) {
                g = {
                    device_id: e.device_id,
                    device_name: e.device_id === NO_DEVICE_ID ? t("noDeviceGroupName") : (e.device_name || e.device_id),
                    device_meta: e.device_meta || "",
                    total_records: 0,
                    total_bytes: 0,
                    items: []
                };
                groups.set(e.device_id, g);
            }
            g.items.push(entry);
            g.total_records += e.record_count;
            g.total_bytes += e.disk_bytes || 0;
        }

        const groupArr = Array.from(groups.values());
        groupArr.sort((a, b) => {
            if (a.device_id === NO_DEVICE_ID && b.device_id !== NO_DEVICE_ID) return 1;
            if (b.device_id === NO_DEVICE_ID && a.device_id !== NO_DEVICE_ID) return -1;
            if (sortMode === "records_desc") {
                if (b.total_records !== a.total_records) return b.total_records - a.total_records;
                return b.total_bytes - a.total_bytes;
            }
            return a.device_name.localeCompare(b.device_name, state.lang, { sensitivity: "base" });
        });

        const isIncludeMode = state.activeRuleMode === "include";

        container.innerHTML = groupArr.map((g) => {
            const isNoDevice = g.device_id === NO_DEVICE_ID;
            const isExpanded = state.expandedDevices.has(g.device_id);
            const allDeviceEntities = state.deviceEntitiesMap.get(g.device_id) || [];
            const allDevInList = allDeviceEntities.length > 0 && allDeviceEntities.every((it) => activeEntitySet.has(it.entity_id));
            const devAttr = escapeHtml(g.device_id);
            const metaSummary = t("deviceMetaSummary", {
                meta: g.device_meta,
                sep: g.device_meta ? " • " : "",
                count: formatNumber(g.items.length),
                records: formatNumber(g.total_records),
                size: formatBytes(g.total_bytes)
            });

            let ruleBtnLabel;
            if (isIncludeMode) {
                ruleBtnLabel = isNoDevice
                    ? (allDevInList ? t("noDeviceRemoveIncludeWhole") : t("noDeviceIncludeWhole"))
                    : (allDevInList ? t("deviceRemoveIncludeWhole") : t("deviceIncludeWhole"));
            } else {
                ruleBtnLabel = isNoDevice
                    ? (allDevInList ? t("noDeviceIncludeAll") : t("noDeviceExcludeAll"))
                    : (allDevInList ? t("deviceIncludeAll") : t("deviceExcludeAll"));
            }

            let selectedInGroup = 0;
            for (const it of g.items) {
                if (state.selectedPurgeEntities.has(it.entity.entity_id)) selectedInGroup += 1;
            }

            const bulkPurgeBtnHtml = selectedInGroup > 0
                ? `<button type="button" class="danger btn-sm" data-action="device-bulk-purge" data-device-id="${devAttr}">
             ${escapeHtml(t("purgeSelectedBtn", { count: formatNumber(selectedInGroup) }))}
           </button>`
                : "";

            return `
        <div class="device-group">
          <div class="device-header ${isExpanded ? "expanded" : ""}">
            <button type="button" class="device-toggle" aria-expanded="${isExpanded}" data-action="toggle-device" data-device-id="${devAttr}">
              <span class="device-chevron" aria-hidden="true">${isExpanded ? "▼" : "▶"}</span>
              <span class="device-title">${escapeHtml(g.device_name)}</span>
              <span class="device-meta">${escapeHtml(metaSummary)}</span>
            </button>
            <div class="flex-row">
              ${bulkPurgeBtnHtml}
              <button type="button" class="btn-sm" data-action="device-rule" data-device-id="${devAttr}" data-enable="${!allDevInList}">
                ${escapeHtml(ruleBtnLabel)}
              </button>
            </div>
          </div>
          ${isExpanded ? buildTableHtml(g.items, activeEntitySet, g.device_id, totalBytes) : ""}
        </div>
      `;
        }).join("");

        applyIndeterminateStates(container);
        restoreFocusDescriptor(container, focusDescriptor);
    }

    function formatYamlScalar(val) {
        if (typeof val === "boolean") return String(val);
        if (typeof val === "number" && Number.isFinite(val)) return String(val);
        const str = String(val);
        return TAGGED_SCALAR_RE.test(str) ? str : JSON.stringify(str);
    }

    function buildYamlPreview(cfg) {
        const header =
            "# This file contains the configuration managed by the Recorder GUI Manager app.\n" +
            "# It is referenced by the 'recorder: !include recorder_manager.yaml' line in configuration.yaml.\n\n";

        if (!cfg) return header + "{}\n";

        const lines = [];
        for (const key of YAML_TOP_KEYS) {
            if (cfg[key] !== undefined && cfg[key] !== null && cfg[key] !== "") {
                lines.push(`${key}: ${formatYamlScalar(cfg[key])}`);
            }
        }

        for (const filterKey of RULE_SECTIONS) {
            const section = cfg[filterKey] && typeof cfg[filterKey] === "object" ? cfg[filterKey] : {};
            const subBlocks = [];
            for (const sub of RULE_LIST_KEYS) {
                const rawList = Array.isArray(section[sub]) ? section[sub] : [];
                const items = Array.from(new Set(rawList.map((x) => String(x).trim()).filter(Boolean))).sort();
                if (items.length > 0) {
                    subBlocks.push(`  ${sub}:`);
                    for (const item of items) {
                        subBlocks.push(`    - ${formatYamlScalar(item)}`);
                    }
                }
            }
            if (subBlocks.length > 0) {
                lines.push(`${filterKey}:`);
                lines.push(...subBlocks);
            }
        }

        return header + (lines.length > 0 ? lines.join("\n") + "\n" : "{}\n");
    }

    function openCodeModal({
        title,
        intro = "",
        content = "",
        contentHtml = null,
        titleColorClass = "",
        confirmLabel = null,
        confirmClass = "primary",
        onConfirm = null
    }) {
        const titleEl = $("codeModalTitle");
        titleEl.textContent = title;
        titleEl.className = titleColorClass;

        const introEl = $("codeModalIntro");
        introEl.textContent = intro;
        showElement("codeModalIntro", Boolean(intro));

        const contentEl = $("codeModalContent");
        if (contentHtml !== null) {
            contentEl.innerHTML = contentHtml;
        } else {
            contentEl.textContent = content;
        }

        const hasConfirm = Boolean(confirmLabel && typeof onConfirm === "function");
        state.codeModalConfirmHandler = hasConfirm ? onConfirm : null;

        const confirmBtn = $("codeModalConfirmBtn");
        if (confirmBtn) {
            confirmBtn.textContent = confirmLabel || "";
            confirmBtn.className = hasConfirm ? confirmClass : "primary hidden";
        }
        showElement("codeModalCancelBtn", hasConfirm);
        showElement("codeModalCloseBtn", !hasConfirm);

        openModal("codeModal");
    }

    function toggleYamlModal() {
        openCodeModal({
            title: t("yamlModalTitle"),
            content: buildYamlPreview(state.config)
        });
    }

    function showRestartBanner(reverted = false) {
        $("restartBannerTitleEl").textContent = reverted
            ? t("restartBannerRevertedTitle")
            : t("restartBannerTitle");
        $("restartBannerDescEl").textContent = reverted
            ? t("restartBannerRevertedDesc")
            : t("restartBannerDesc");
        showElement("restartBanner", true);
    }

    async function confirmInitialize() {
        const btn = $("confirmInitBtn");
        btn.disabled = true;
        try {
            const { ok, data } = await apiRequest("api/initialize", { method: "POST" });
            if (ok) {
                state.suppressFirstRunModal = false;
                closeModal("firstRunModal");
                showToast(t("toastInitDone"));
                await loadState();
            } else {
                showToast(getApiErrorMessage(data), "error");
            }
        } catch (exc) {
            console.error("Initialization error:", exc);
            showToast(t("errActionFailed"), "error");
        } finally {
            btn.disabled = false;
        }
    }

    async function confirmManualInitialize() {
        const btn = $("confirmManualInitBtn");
        if (btn) btn.disabled = true;
        try {
            const { ok, data } = await apiRequest("api/initialize-manual", { method: "POST" });
            if (ok) {
                state.suppressFirstRunModal = true;
                closeModal("firstRunModal");
                showToast(t("toastManualInitDone"));
                await loadState();
            } else {
                showToast(getApiErrorMessage(data), "error");
            }
        } catch (exc) {
            console.error("Manual initialization error:", exc);
            showToast(t("errActionFailed"), "error");
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function migrateDrift() {
        const btn = $("driftMigrateBtn");
        btn.disabled = true;
        try {
            const { ok, data } = await apiRequest("api/migrate-drift", { method: "POST" });
            if (ok) {
                showToast(t("toastDriftDone"));
                showRestartBanner(false);
                await loadState();
            } else {
                showToast(getApiErrorMessage(data), "error");
            }
        } catch (exc) {
            console.error("Drift migration error:", exc);
            showToast(t("errActionFailed"), "error");
        } finally {
            btn.disabled = false;
        }
    }

    async function persistConfigRequest() {
        const { ok, data } = await apiRequest("api/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ config: state.config })
        });
        if (!ok) {
            throw new Error(getApiErrorMessage(data));
        }
        if (data.config) {
            state.config = cloneData(data.config);
            state.lastSavedConfig = cloneData(state.config);
            ensureRuleSections();
            state.activeRuleMode = hasActiveIncludeRules() ? "include" : "exclude";
            syncConfigToForm();
            applyModeLabels();
        }
        clearDirty();
        showRestartBanner(false);
    }

    function computeYamlDiffHtml(oldText, newText) {
        const oldLines = String(oldText || "").split("\n");
        const newLines = String(newText || "").split("\n");
        const m = oldLines.length;
        const n = newLines.length;

        const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
        for (let i = m - 1; i >= 0; i -= 1) {
            for (let j = n - 1; j >= 0; j -= 1) {
                if (oldLines[i] === newLines[j]) {
                    dp[i][j] = dp[i + 1][j + 1] + 1;
                } else {
                    dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
                }
            }
        }

        const out = [];
        let i = 0;
        let j = 0;
        let changes = 0;

        while (i < m && j < n) {
            if (oldLines[i] === newLines[j]) {
                i += 1;
                j += 1;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                out.push(`<span class="diff-line diff-del">- ${escapeHtml(oldLines[i])}</span>`);
                i += 1;
                changes += 1;
            } else {
                out.push(`<span class="diff-line diff-add">+ ${escapeHtml(newLines[j])}</span>`);
                j += 1;
                changes += 1;
            }
        }
        while (i < m) {
            out.push(`<span class="diff-line diff-del">- ${escapeHtml(oldLines[i])}</span>`);
            i += 1;
            changes += 1;
        }
        while (j < n) {
            out.push(`<span class="diff-line diff-add">+ ${escapeHtml(newLines[j])}</span>`);
            j += 1;
            changes += 1;
        }

        return { changes, html: out.join("") };
    }

    async function executeConfirmedSave() {
        closeModal("codeModal");
        if (!state.config) return;
        const btn = $("saveBtn");
        btn.disabled = true;
        try {
            await persistConfigRequest();
            renderAllConfigViews();
            const shouldRestart = await showConfirmModal({
                title: t("restartModalTitle"),
                message: `${t("restartModalBody")}\n\n${t("restartModalQuestion")}`,
                confirmLabel: t("restartYesBtn"),
                confirmClass: "primary"
            });
            if (shouldRestart) await restartHA(true);
        } catch (exc) {
            console.error("Save error:", exc);
            showToast(exc instanceof Error && exc.message ? exc.message : t("errActionFailed"), "error");
        } finally {
            btn.disabled = false;
        }
    }

    function saveConfig() {
        if (!state.config) return;
        updateGeneral();

        const oldYaml = buildYamlPreview(state.lastSavedConfig || state.config);
        const newYaml = buildYamlPreview(state.config);
        const { changes, html } = computeYamlDiffHtml(oldYaml, newYaml);

        if (changes === 0) {
            showToast(t("toastNoChangesToSave"));
            return;
        }

        openCodeModal({
            title: t("saveDiffModalTitle"),
            intro: t("saveDiffModalIntro", { count: formatNumber(changes) }),
            contentHtml: html,
            confirmLabel: t("confirmSaveBtn"),
            confirmClass: "primary",
            onConfirm: executeConfirmedSave
        });
    }

    async function confirmAndRevert() {
        const isManual = state.appState?.install_mode === "manual";
        const message = isManual
            ? [
                t("revertManualModalIntro"),
                `• ${t("revertManualBullet1")}`,
                `• ${t("revertManualBullet2")}`,
                `• ${t("revertManualBullet3")}`
            ].join("\n")
            : [
                t("revertModalIntro"),
                `• ${t("revertBullet1")}`,
                `• ${t("revertBullet2")}`,
                `• ${t("revertBullet3")}`,
                `• ${t("revertBullet4")}`
            ].join("\n");

        const confirmed = await showConfirmModal({
            title: t("revertModalTitle"),
            message,
            confirmLabel: t("revertConfirmBtn"),
            confirmClass: "danger",
            titleColorClass: "text-danger"
        });
        if (!confirmed) return;

        try {
            const { ok, data } = await apiRequest("api/revert", { method: "POST" });
            if (!ok) {
                showToast(getApiErrorMessage(data), "error");
                return;
            }
            state.suppressFirstRunModal = true;
            clearDirty();
            showRestartBanner(true);
            await loadState();

            const doneMsg = data.configuration_modified
                ? `${t("revertDoneSummaryText", { lines: formatNumber(data.uncommented_lines || 0) })}\n\n${t("revertDoneNextStep")}`
                : `${t("revertManualDoneSummaryText")}\n\n${t("revertDoneNextStep")}`;

            const shouldRestart = await showConfirmModal({
                title: t("revertDoneTitle"),
                message: doneMsg,
                confirmLabel: t("restartYesBtn"),
                confirmClass: "primary"
            });
            if (shouldRestart) await restartHA(true);
        } catch (exc) {
            console.error("Revert error:", exc);
            showToast(t("errActionFailed"), "error");
        }
    }

    async function confirmAndRepack() {
        const confirmed = await showConfirmModal({
            title: t("repackModalTitle"),
            message: `${t("repackModalBody")}\n\n${t("repackModalNote")}`,
            confirmLabel: t("executeRepackBtn"),
            confirmClass: "warning",
            titleColorClass: "text-warning"
        });
        if (!confirmed) return;

        try {
            const { ok, data } = await apiRequest("api/repack", { method: "POST" });
            if (ok) {
                showToast(t("toastRepackSent"));
                scheduleReloadState(3000);
            } else {
                showToast(getApiErrorMessage(data), "error");
            }
        } catch (exc) {
            console.error("Repack error:", exc);
            showToast(t("errActionFailed"), "error");
        }
    }

    function configurePurgeModal(targetIds, summaryText, showListBox) {
        state.pendingPurgeEntities = targetIds;
        const ruleSets = buildRuleSets();
        const allExcludedInDraft = targetIds.length > 0 && targetIds.every((id) => isEntityExcludedInDraft(id, ruleSets));
        $("purgeAlsoExcludeCheck").checked = allExcludedInDraft;
        $("purgeSummary").textContent = summaryText;

        const listBox = $("purgeEntityListBox");
        showElement("purgeEntityListBox", showListBox);
        listBox.innerHTML = showListBox
            ? targetIds.map((id) => `<div><code>${escapeHtml(id)}</code></div>`).join("")
            : "";

        openModal("purgeModal");
    }

    function openPurgeModal(entityId) {
        configurePurgeModal([entityId], t("purgeSummaryText", { entity: entityId }), false);
    }

    function openBulkPurgeModal() {
        const ids = Array.from(state.selectedPurgeEntities);
        if (ids.length === 0) return;
        configurePurgeModal(ids, t("purgeBulkSummaryText", { count: formatNumber(ids.length) }), true);
    }

    function openDeviceBulkPurgeModal(deviceId) {
        if (!state.appState) return;
        const visible = getFilteredEntities(buildRuleSets());
        const ids = visible
            .filter(({ entity }) => entity.device_id === deviceId && state.selectedPurgeEntities.has(entity.entity_id))
            .map(({ entity }) => entity.entity_id);
        if (ids.length === 0) return;
        configurePurgeModal(ids, t("purgeBulkSummaryText", { count: formatNumber(ids.length) }), true);
    }

    function applyBlockFromRecording(entityIds) {
        if (!state.config) return;
        ensureRuleSections();
        const ruleSets = buildRuleSets();
        const targetSet = new Set(entityIds);
        const exclSet = new Set(state.config.exclude.entities);

        if (ruleSets.isIncludeMode) {
            state.config.include.entities = state.config.include.entities.filter((id) => !targetSet.has(id));
            for (const eid of entityIds) {
                const entObj = state.entityMap.get(eid);
                const stillIncluded = entObj && (
                    ruleSets.incDomains.has(entObj.domain) ||
                    ruleSets.incGlobs.some((rx) => rx.test(eid))
                );
                if (stillIncluded && !exclSet.has(eid)) {
                    state.config.exclude.entities.push(eid);
                    exclSet.add(eid);
                }
            }
            return;
        }

        for (const eid of entityIds) {
            if (!exclSet.has(eid)) {
                state.config.exclude.entities.push(eid);
                exclSet.add(eid);
            }
        }
    }

    async function executePurge() {
        if (state.pendingPurgeEntities.length === 0) return;
        const btn = $("executePurgeBtn");
        btn.disabled = true;

        const alsoExclude = $("purgeAlsoExcludeCheck").checked;
        const targetIds = [...state.pendingPurgeEntities];
        let exclusionRulesSaved = false;
        let configBackup = null;
        let prevDirty = state.dirty;

        try {
            const keepDaysInput = $("purgeDaysInput");
            const keepDays = clampInt(keepDaysInput.value, 0, 3650, 0);
            keepDaysInput.value = String(keepDays);

            if (alsoExclude) {
                configBackup = cloneData(state.config);
                prevDirty = state.dirty;
                applyBlockFromRecording(targetIds);
                markDirty();
                try {
                    await persistConfigRequest();
                    exclusionRulesSaved = true;
                } catch (exc) {
                    console.error("Failed to save exclusion rules; purge was not sent:", exc);
                    state.config = configBackup;
                    if (prevDirty) markDirty();
                    else clearDirty();
                    closeModal("purgeModal");
                    showToast(t("toastPurgeRulesSaveFailed"), "error");
                    return;
                }
            }

            const { ok, data } = await apiRequest("api/purge", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ entity_ids: targetIds, keep_days: keepDays })
            });

            if (!ok) {
                closeModal("purgeModal");
                if (exclusionRulesSaved) {
                    renderAllConfigViews();
                    showToast(t("toastPurgeFailedRulesSaved"), "error");
                } else {
                    showToast(getApiErrorMessage(data), "error");
                }
                return;
            }

            closeModal("purgeModal");
            for (const id of targetIds) {
                state.selectedPurgeEntities.delete(id);
            }
            renderAllConfigViews();
            showToast(alsoExclude ? t("toastPurgeAndExcludeSent") : t("toastPurgeSent"));
            scheduleReloadState(2000);
        } catch (exc) {
            console.error("Purge error:", exc);
            closeModal("purgeModal");
            if (exclusionRulesSaved) {
                renderAllConfigViews();
                showToast(t("toastPurgeFailedRulesSaved"), "error");
            } else {
                showToast(t("errActionFailed"), "error");
            }
        } finally {
            btn.disabled = false;
        }
    }

    async function restartHA(skipConfirm = false) {
        if (!skipConfirm) {
            const confirmed = await showConfirmModal({
                title: t("restartHaBtn"),
                message: t("confirmRestartDialog"),
                confirmLabel: t("restartYesBtn"),
                confirmClass: "warning",
                titleColorClass: "text-warning"
            });
            if (!confirmed) return;
        }

        try {
            const { ok, data } = await apiRequest("api/restart-ha", { method: "POST" });
            if (!ok) {
                if (data.config_invalid) {
                    openCodeModal({
                        title: t("configErrorModalTitle"),
                        intro: t("configErrorModalBody"),
                        content: data.detail || "",
                        titleColorClass: "text-danger"
                    });
                } else {
                    showToast(getApiErrorMessage(data), "error");
                }
                return;
            }
            hideElement("restartBanner");
            showToast(t("toastRestarting"));
        } catch (exc) {
            console.error("Home Assistant restart error:", exc);
            showToast(t("errActionFailed"), "error");
        }
    }

    async function waitForAddonStop(timeoutMs = 18000, pollIntervalMs = 500) {
        const deadline = Date.now() + timeoutMs;
        let consecutiveFailures = 0;

        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), Math.min(3000, remaining));
            try {
                const resp = await fetch("api/heartbeat", { cache: "no-store", signal: controller.signal });
                if (resp.status >= 500) return true;
                consecutiveFailures = 0;
            } catch (_) {
                consecutiveFailures += 1;
                if (consecutiveFailures >= 2) return true;
            } finally {
                clearTimeout(timer);
            }
        }
        return false;
    }

    function stopBackgroundTasks() {
        state.isStopped = true;
        if (state.heartbeatTimer) {
            clearInterval(state.heartbeatTimer);
            state.heartbeatTimer = null;
        }
        if (state.delayedReloadTimer) {
            clearTimeout(state.delayedReloadTimer);
            state.delayedReloadTimer = null;
        }
        if (state.toastTimer) {
            clearTimeout(state.toastTimer);
            state.toastTimer = null;
        }
        state.modalStack = [];
    }

    async function stopAddon() {
        if (!(await confirmDiscardIfDirty())) return;
        const buttons = Array.from(document.querySelectorAll("[data-stop-addon]"));
        buttons.forEach((button) => { button.disabled = true; });
        try {
            const { ok, data } = await apiRequest("api/stop-addon", { method: "POST" });
            if (!ok || !(await waitForAddonStop())) {
                showToast(getApiErrorMessage(data), "error");
                return;
            }
            clearDirty();
            stopBackgroundTasks();
            document.body.innerHTML = `<div class="stopped-screen"><h2>${escapeHtml(t("stoppedTitle"))}</h2><p>${escapeHtml(t("stoppedDesc"))}</p></div>`;
        } catch (exc) {
            console.error("Stop addon error:", exc);
            showToast(t("errActionFailed"), "error");
        } finally {
            buttons.filter((button) => button.isConnected).forEach((button) => { button.disabled = false; });
        }
    }

    function bindEntitiesDelegation() {
        const container = $("entitiesContainer");
        let lastShiftKey = false;

        container.addEventListener("click", (event) => {
            lastShiftKey = Boolean(event.shiftKey);

            const target = event.target;
            if (!(target instanceof Element)) return;
            const actionEl = target.closest("[data-action]");
            if (!actionEl) return;

            const action = actionEl.dataset.action;
            if (action === "open-purge") {
                openPurgeModal(actionEl.dataset.entityId);
            } else if (action === "device-bulk-purge") {
                openDeviceBulkPurgeModal(actionEl.dataset.deviceId);
            } else if (action === "device-rule") {
                toggleDeviceRule(actionEl.dataset.deviceId, actionEl.dataset.enable === "true");
            } else if (action === "toggle-device") {
                toggleDeviceExpand(actionEl.dataset.deviceId);
            }
        });

        container.addEventListener("change", (event) => {
            const target = event.target;
            if (!(target instanceof HTMLInputElement)) return;
            const action = target.dataset.action;
            if (action === "purge-select") {
                const useShift = lastShiftKey;
                lastShiftKey = false;
                togglePurgeSelect(target.dataset.entityId, target.checked, useShift);
            } else if (action === "entity-rule") {
                toggleEntityRule(target.dataset.entityId, target.checked);
            } else if (action === "scope-purge-select") {
                const scopeId = target.dataset.deviceId !== undefined ? target.dataset.deviceId : null;
                toggleScopePurgeSelect(target.checked, scopeId);
            }
        });
    }

    function bindModalEvents() {
        document.querySelectorAll("[data-close-modal]").forEach((btn) => {
            btn.addEventListener("click", () => {
                closeModal(btn.getAttribute("data-close-modal"));
            });
        });

        const backupsList = $("backupsList");
        if (backupsList) {
            backupsList.addEventListener("click", (event) => {
                const target = event.target;
                if (!(target instanceof Element)) return;
                const btn = target.closest('[data-action="restore-backup"]');
                if (btn && btn.dataset.filename) {
                    restoreBackup(btn.dataset.filename);
                }
            });
        }

        document.querySelectorAll('.modal-backdrop[data-close-on-backdrop="true"]').forEach((backdrop) => {
            backdrop.addEventListener("mousedown", (event) => {
                state.backdropMouseDownId = event.target === backdrop ? backdrop.id : null;
            });
            backdrop.addEventListener("click", (event) => {
                if (event.target === backdrop && state.backdropMouseDownId === backdrop.id) {
                    closeModal(backdrop.id);
                }
                state.backdropMouseDownId = null;
            });
        });

        const confirmBackdrop = $("confirmDialogModal");
        confirmBackdrop.addEventListener("mousedown", (event) => {
            state.backdropMouseDownId = event.target === confirmBackdrop ? confirmBackdrop.id : null;
        });
        confirmBackdrop.addEventListener("click", (event) => {
            if (event.target === confirmBackdrop && state.backdropMouseDownId === confirmBackdrop.id) {
                resolveConfirmModal(false);
            }
            state.backdropMouseDownId = null;
        });

        document.addEventListener("keydown", (event) => {
            const top = state.modalStack[state.modalStack.length - 1];
            if (!top) return;

            if (event.key === "Escape") {
                if (top.id === "confirmDialogModal") {
                    event.preventDefault();
                    resolveConfirmModal(false);
                } else if (CLOSABLE_MODAL_IDS.has(top.id)) {
                    event.preventDefault();
                    closeModal(top.id);
                }
                return;
            }

            if (event.key === "Tab") {
                const modalEl = $(top.id);
                if (!modalEl) return;
                const focusables = getFocusableElements(modalEl);
                if (focusables.length === 0) {
                    event.preventDefault();
                    return;
                }
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey && (document.activeElement === first || !modalEl.contains(document.activeElement))) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && (document.activeElement === last || !modalEl.contains(document.activeElement))) {
                    event.preventDefault();
                    first.focus();
                }
            }
        });
    }

    function closeMoreMenu() {
        const menu = $("moreMenu");
        const btn = $("moreMenuBtn");
        if (menu) menu.classList.add("hidden");
        if (btn) btn.setAttribute("aria-expanded", "false");
    }

    function bindTabsAndMenu() {
        const moreBtn = $("moreMenuBtn");
        const moreMenu = $("moreMenu");
        if (moreBtn && moreMenu) {
            moreBtn.addEventListener("click", (event) => {
                event.stopPropagation();
                const willOpen = moreMenu.classList.contains("hidden");
                moreMenu.classList.toggle("hidden", !willOpen);
                moreBtn.setAttribute("aria-expanded", String(willOpen));
            });

            moreMenu.addEventListener("click", (event) => {
                if (event.target instanceof Element && event.target.closest('button[role="menuitem"]')) {
                    closeMoreMenu();
                }
            });

            document.addEventListener("click", (event) => {
                const wrapper = $("moreMenuWrapper");
                if (wrapper && !wrapper.contains(event.target)) {
                    closeMoreMenu();
                }
            });
        }

        const accordion = $("rulesAccordion");
        if (accordion) {
            if (getStoredPreference("rm_rules_open") === "true") accordion.open = true;
            accordion.addEventListener("toggle", () => {
                storePreference("rm_rules_open", String(accordion.open));
            });
        }
    }

    function bindStaticEvents() {
        $("langSelect").addEventListener("change", (event) => setLanguage(event.target.value));
        $("themeBtn").addEventListener("click", toggleTheme);
        $("refreshBtn").addEventListener("click", refreshData);
        $("yamlPreviewBtn").addEventListener("click", toggleYamlModal);
        const exportBtn = $("exportYamlBtn");
        if (exportBtn) exportBtn.addEventListener("click", exportYaml);
        const importBtn = $("importYamlBtn");
        const importInput = $("importYamlInput");
        if (importBtn && importInput) {
            importBtn.addEventListener("click", () => importInput.click());
            importInput.addEventListener("change", handleImportYaml);
        }
        const backupsBtn = $("backupsBtn");
        if (backupsBtn) backupsBtn.addEventListener("click", openBackupsModal);
        $("saveBtn").addEventListener("click", saveConfig);
        $("restartHaBtn").addEventListener("click", () => restartHA(false));
        $("revertBtn").addEventListener("click", confirmAndRevert);
        $("openRepackBtn").addEventListener("click", confirmAndRepack);
        document.querySelectorAll("[data-stop-addon]").forEach((btn) => {
            btn.addEventListener("click", stopAddon);
        });

        const undoBtn = $("undoChangesBtn");
        if (undoBtn) undoBtn.addEventListener("click", undoUnsavedChanges);

        document.querySelectorAll("[data-quick-filter]").forEach((btn) => {
            btn.addEventListener("click", () => setQuickFilter(btn.dataset.quickFilter));
        });

        const domainSummaryBar = $("domainSummaryBar");
        if (domainSummaryBar) {
            domainSummaryBar.addEventListener("click", (event) => {
                const btn = event.target instanceof Element ? event.target.closest("[data-domain-pill]") : null;
                if (!btn) return;
                const dom = btn.dataset.domainPill;
                const sel = $("domainFilter");
                sel.value = sel.value === dom ? "" : dom;
                renderEntities();
            });
        }

        const scrollTopBtn = $("scrollTopBtn");
        if (scrollTopBtn) {
            const onScroll = () => {
                scrollTopBtn.classList.toggle("show", window.scrollY > 300);
            };
            window.addEventListener("scroll", onScroll, { passive: true });
            scrollTopBtn.addEventListener("click", () => {
                window.scrollTo({ top: 0, behavior: "smooth" });
            });
            onScroll();
        }

        const createBackupBtn = $("createBackupBtn");
        if (createBackupBtn) createBackupBtn.addEventListener("click", createManualBackup);

        const codeConfirmBtn = $("codeModalConfirmBtn");
        if (codeConfirmBtn) {
            codeConfirmBtn.addEventListener("click", () => {
                const handler = state.codeModalConfirmHandler;
                state.codeModalConfirmHandler = null;
                if (typeof handler === "function") handler();
            });
        }

        const manualInitBtn = $("confirmManualInitBtn");
        if (manualInitBtn) manualInitBtn.addEventListener("click", confirmManualInitialize);

        $("errorRefreshBtn").addEventListener("click", refreshData);
        $("restartNowBannerBtn").addEventListener("click", () => restartHA(true));
        $("restartLaterBannerBtn").addEventListener("click", () => hideElement("restartBanner"));
        $("driftMigrateBtn").addEventListener("click", migrateDrift);

        $("globInput").addEventListener("input", debounce(updateGlobPreview, 120));
        $("globInput").addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                addGlob();
            }
        });
        $("addGlobBtn").addEventListener("click", addGlob);
        $("modeToggleBtn").addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            toggleRuleMode();
        });
        ["purgeKeepDays", "commitInterval", "autoPurgeCheck", "autoRepackCheck"].forEach((id) => {
            $(id).addEventListener("change", updateGeneral);
        });
        $("domainRuleBtn").addEventListener("click", addDomainRule);
        $("eventTypeInput").addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                addEventTypeRule();
            }
        });
        $("eventRuleBtn").addEventListener("click", addEventTypeRule);

        $("globalBulkPurgeBtn").addEventListener("click", openBulkPurgeModal);
        $("expandAllBtn").addEventListener("click", expandAllDevices);
        $("collapseAllBtn").addEventListener("click", collapseAllDevices);
        $("searchInput").addEventListener("input", debounce(renderEntities, 120));
        $("domainFilter").addEventListener("change", renderEntities);
        $("statusFilter").addEventListener("change", renderEntities);
        $("sortMode").addEventListener("change", renderEntities);
        $("viewMode").addEventListener("change", onViewModeChange);

        $("confirmInitBtn").addEventListener("click", confirmInitialize);
        $("executePurgeBtn").addEventListener("click", executePurge);
        $("confirmDialogCancelBtn").addEventListener("click", () => resolveConfirmModal(false));
        $("confirmDialogOkBtn").addEventListener("click", () => resolveConfirmModal(true));

        bindEntitiesDelegation();
        bindModalEvents();
        bindTabsAndMenu();

        window.addEventListener("beforeunload", (event) => {
            if (state.dirty && !state.isStopped) {
                event.preventDefault();
                event.returnValue = "";
            }
        });
    }

    async function bootstrap() {
        bindStaticEvents();
        state.heartbeatTimer = setInterval(() => {
            if (!document.hidden && !state.isStopped) {
                fetch("api/heartbeat", { cache: "no-store" }).catch(() => { });
            }
        }, 60000);
        await initLocales();
        await loadState();
    }

    bootstrap();
})();