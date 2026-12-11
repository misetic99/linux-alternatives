import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8");
const installs = fs.readFileSync(new URL("../site/install-core.js", import.meta.url), "utf8");

// A small DOM surface for exercising the rendered text, links and event handlers.
class Node {
  constructor(tagName, text = "") {
    this.tagName = tagName;
    this.nodes = [];
    this.value = text;
    this.attributes = {};
    this.events = {};
  }
  get children() { return this.nodes.filter((node) => node.tagName !== "#text"); }
  get textContent() { return this.value + this.nodes.map((node) => node.textContent).join(""); }
  set textContent(value) { this.value = String(value); this.nodes = []; }
  set innerHTML(value) { throw new Error("HTML rendering is not allowed"); }
  append(...nodes) { this.nodes.push(...nodes); }
  replaceChildren(...nodes) { this.nodes = nodes; this.value = ""; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.focused = true; }
}

async function render(apps) {
  const nodes = Object.fromEntries(["results", "count", "empty", "error", "chips", "q", "distro"].map((id) => [id, new Node("div")]));
  const body = new Node("body");
  vm.runInNewContext(installs + "\n" + source, {
    URL,
    document: {
      body,
      createElement: (tag) => new Node(tag),
      createTextNode: (text) => new Node("#text", text),
      getElementById: (id) => nodes[id],
    },
    fetch: async () => ({ ok: true, json: async () => apps }),
  });
  await new Promise(setImmediate);
  nodes.open = () => {
    find(nodes.results, "button")[0].events.click();
    return body.nodes[0];
  };
  return nodes;
}

function find(root, tag) {
  return [...(root.tagName === tag ? [root] : []), ...root.nodes.flatMap((node) => find(node, tag))];
}

function app(overrides = {}) {
  return {
    id: "example", name: "Example", vendor: "Example vendor", category: "other",
    homepage: "https://example.org", aliases: ["Example Suite"], verified: false,
    alternatives: [], wine: { status: "untested", report_count: 0 }, reports: [],
    ...overrides,
  };
}

function report(overrides = {}) {
  return {
    app: "example", app_version: "1.0", runner: { type: "proton", version: "9.0" },
    distro: "Example Linux", status: "gold", reporter: "tester", date: "2026-01-15",
    ...overrides,
  };
}

test("app details expose aliases, official links and an explicit untested state", async () => {
  const results = (await render([app()])).open();
  assert.match(results.textContent, /App details and reports \(0\)/);
  assert.match(results.textContent, /Also known as: Example Suite/);
  assert.match(results.textContent, /No compatibility reports yet. Compatibility is untested./);
  assert.equal(find(results, "a")[0].href, "https://example.org");
});

test("reports show newest first with runner, version, attribution and all adjustments", async () => {
  const results = (await render([app({
    wine: { status: "gold", report_count: 2 },
    reports: [report(), report({
      app_version: "2.0", date: "2026-02-01", runner: { type: "bottles", version: "51" },
      tweaks: { windows_version: "Windows 10", winetricks: ["corefonts"], env: { EXAMPLE: "value" } },
      notes: "Opens files.\nPrinting was not tested.",
    })],
  })])).open();
  assert.deepEqual(find(results, "h4").map((node) => node.textContent), ["Version 2.0", "Version 1.0"]);
  for (const expected of ["Bottles 51", "Proton 9.0", "Example Linux", "Reported by tester", "Result: gold", "Windows version: Windows 10", "Winetricks: corefonts", "EXAMPLE=value", "Opens files.\nPrinting was not tested."]) {
    assert.ok(results.textContent.includes(expected), expected);
  }
  assert.deepEqual(find(results, "time").map((node) => node.dateTime), ["2026-02-01", "2026-01-15"]);
});

test("community text stays literal and unsafe source and homepage links are omitted", async () => {
  const literal = '<img src=x onerror="alert(1)">';
  const results = (await render([app({
    homepage: "javascript:alert(1)",
    wine: { status: "gold", appdb_url: "javascript:alert(1)" },
    reports: [report({ notes: literal, tweaks: { env: { EXAMPLE: literal } } })],
    alternatives: [{
      fit: "partial", notes: literal, sources: ["javascript:alert(1)", "https://example.org/source"],
      alternative: { name: literal, homepage: "javascript:alert(1)", license: "MIT", install: [{ method: "apt", ref: "foo; echo bad" }] },
    }],
  })])).open();
  assert.ok(results.textContent.includes(literal));
  assert.equal(find(results, "img").length, 0);
  assert.deepEqual(find(results, "a").map((node) => node.href), ["https://example.org/source", "https://example.org/source"]);
  assert.equal(find(results, "code").some((node) => node.textContent.startsWith("sudo")), false);
});

test("search keeps app details and reports attached to matching results", async () => {
  const nodes = await render([app(), app({ id: "second", name: "Second", aliases: [] })]);
  nodes.q.events.input({ target: { value: "Example Suite" } });
  assert.equal(nodes.results.children.length, 1);
  assert.match(nodes.results.textContent, /Alternatives & install options/);
  assert.equal(nodes.count.textContent, "1 of 2 apps");
});

test("all installation options are visible and distribution changes keep cross-distribution routes", async () => {
  const nodes = await render([app({ alternatives: [{
    id: "example-alt", fit: "partial", alternative: {
      name: "Example alternative", homepage: "https://example.org", license: "MIT", install: [
        { method: "apt", ref: "example", distros: ["debian"], sources: ["https://example.org/debian"] },
        { method: "dnf", ref: "example-fedora", distros: ["fedora"] },
        { method: "flatpak", ref: "org.example.App", distros: ["any"] },
        { method: "download", ref: "https://example.org/download", distros: ["any"] },
      ],
    },
  }] })]);
  assert.equal(find(nodes.results, "code").length, 0);
  const details = nodes.open();
  assert.equal(details.open, true);
  assert.equal(find(details, "code").length, 3);
  assert.ok(find(details, "a").some((a) => a.href === "https://example.org/download"));
  const select = find(details, "select")[0];
  select.events.change({ target: { value: "fedora" } });
  assert.deepEqual(find(details, "code").map((n) => n.textContent), ["sudo dnf install example-fedora", "flatpak install flathub org.example.App"]);
  assert.equal(nodes.distro.value, "fedora");
  find(details, "button")[0].events.click();
  assert.equal(details.open, false);
});

test("comparison tabs support keyboard navigation, preserve panel state and reset on reopening", async () => {
  const nodes = await render([app()]);
  const dialog = nodes.open();
  const tabs = find(dialog, "button").filter((node) => node.attributes.role === "tab");
  const panels = find(dialog, "div").filter((node) => node.attributes.role === "tabpanel");
  assert.deepEqual(tabs.map((tab) => tab.attributes["aria-selected"]), ["true", "false"]);
  assert.deepEqual(panels.map((panel) => panel.hidden), [false, true]);
  assert.equal(tabs[1].attributes["aria-controls"], panels[1].id);
  assert.equal(panels[1].attributes["aria-labelledby"], tabs[1].id);
  let prevented = false;
  tabs[0].events.keydown({ key: "ArrowRight", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(tabs[1].focused, true);
  assert.equal(tabs[1].tabIndex, 0);
  assert.equal(tabs[0].tabIndex, -1);
  assert.deepEqual(panels.map((panel) => panel.hidden), [true, false]);
  assert.match(panels[1].textContent, /Detailed feature support has not been documented/);
  assert.match(panels[1].textContent, /No alternatives listed yet/);
  tabs[1].events.keydown({ key: "Home", preventDefault() {} });
  assert.equal(panels[0].hidden, false);
  tabs[0].events.keydown({ key: "ArrowLeft", preventDefault() {} });
  assert.equal(panels[1].hidden, false);
  tabs[1].events.click();
  find(dialog, "button")[0].events.click();
  nodes.open();
  assert.equal(find(dialog, "button").filter((node) => node.attributes.role === "tab")[0].attributes["aria-selected"], "true");
});

test("feature matrix shows evidence, unknowns and only documented differences when filtered", async () => {
  const literal = '<img src=x onerror="bad()">';
  const supported = { status: "supported", sources: ["https://example.org/evidence"] };
  const dialog = (await render([app({
    features: [
      { id: "matching", name: "Matching workflow", windows: supported },
      { id: "different", name: "Different workflow", windows: supported },
      { id: "unknown", name: "Unrecorded workflow", windows: supported },
      { id: "limited", name: literal, windows: supported },
    ],
    alternatives: [{ id: "editor", fit: "partial", features: {
      matching: supported,
      different: { status: "unsupported", sources: ["https://example.org/limits"] },
      limited: { status: "partial", notes: literal, sources: ["javascript:bad", "https://example.org/partial"] },
    }, file_formats: { import: ["abc"] }, alternative: { name: "Editor", install: [] } }],
  })])).open();
  const panel = find(dialog, "div").find((node) => node.id === "panel-features");
  const table = find(panel, "table")[0];
  assert.match(table.textContent, /ExampleEditor/);
  assert.match(table.textContent, /Supported/);
  assert.match(table.textContent, /Not supported/);
  assert.match(table.textContent, /Partial support/);
  assert.match(table.textContent, /Unknown/);
  assert.ok(table.textContent.includes(literal));
  assert.equal(find(table, "img").length, 0);
  assert.ok(find(table, "a").every((node) => node.href.startsWith("https://")));
  assert.match(panel.textContent, /Opens formatsabc/);
  assert.match(panel.textContent, /Known missing featuresNot documented/);
  const checkbox = find(panel, "input")[0];
  checkbox.checked = true;
  checkbox.events.change();
  assert.doesNotMatch(table.textContent, /Matching workflow|Unrecorded workflow/);
  assert.match(table.textContent, /Different workflow/);
  checkbox.checked = false;
  checkbox.events.change();
  assert.match(table.textContent, /Matching workflow/);
});

test("matching known support and unknown cells do not become documented differences", async () => {
  const dialog = (await render([app({
    features: [{ id: "workflow", name: "Workflow", windows: { status: "supported" } }],
    alternatives: [{ id: "editor", fit: "good", alternative: { name: "Editor", install: [] } }],
  })])).open();
  const checkbox = find(dialog, "input")[0];
  checkbox.checked = true;
  checkbox.events.change();
  assert.equal(find(dialog, "tbody")[0].children.length, 0);
  const message = find(dialog, "p").find((node) => node.textContent.startsWith("No documented differences."));
  assert.equal(message.hidden, false);
});
