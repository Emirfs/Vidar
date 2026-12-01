import { expect, test } from "bun:test";
import {
  artifactAddress,
  artifactOf,
  elementName,
  hexOf,
  normalizeAddress,
  pageOf,
  toProxy,
  toUpstream,
  tweaksOf,
  withStep,
} from "./previewPins.ts";

test("typed addresses", () => {
  expect(normalizeAddress("5173")).toBe("http://localhost:5173/");
  expect(normalizeAddress(":3000/settings")).toBe("http://localhost:3000/settings");
  expect(normalizeAddress("localhost:1420")).toBe("http://localhost:1420/");
  expect(normalizeAddress("https://staging.example.com/a?b=1")).toBe("https://staging.example.com/a?b=1");
  expect(normalizeAddress("file:///C:/x.html")).toBeUndefined();
  expect(normalizeAddress("  ")).toBeUndefined();
});

test("pages and proxy addresses", () => {
  const proxy = "http://127.0.0.1:5555";
  const upstream = "http://localhost:5173";
  expect(pageOf("http://localhost:5173/a/b?x=1#y")).toBe("http://localhost:5173/a/b");
  expect(toUpstream(`${proxy}/a?x`, proxy, upstream)).toBe(`${upstream}/a?x`);
  expect(toUpstream("http://127.0.0.1:55556/a", proxy, upstream)).toBe("http://127.0.0.1:55556/a");
  expect(toProxy(`${upstream}/settings`, proxy, upstream)).toBe(`${proxy}/settings`);
  expect(toProxy("/about", proxy, upstream)).toBe(`${proxy}/about`);
  expect(toProxy("https://other.example/x", proxy, upstream)).toBe("https://other.example/x");
});

test("element names", () => {
  expect(elementName({ tag: "button", classes: ["btn", "btn-ghost"] })).toBe("button.btn.btn-ghost");
  expect(elementName({ tag: "button", id: "save", classes: ["btn"] })).toBe("button#save");
  expect(elementName({ tag: "a", classes: [] })).toBe("a");
});

test("an artifact's pins belong to the artifact, whichever version shows", () => {
  const token = "0".repeat(32);
  const address = artifactAddress("http://127.0.0.1:7420", token, "landing page");
  expect(address).toBe(`http://127.0.0.1:7420/artifacts/${token}?bridge=1&artifact=landing%20page`);
  expect(pageOf(address)).toBe("artifact:landing page");
  expect(artifactOf(address)).toBe("landing page");
  expect(artifactOf("http://localhost:5173/artifacts/x")).toBeUndefined();
  expect(artifactOf(undefined)).toBeUndefined();
});

test("what was tried on an element becomes the pin's wanted values", () => {
  expect(hexOf("rgb(217, 119, 87)")).toBe("#d97757");
  expect(hexOf("rgba(0, 0, 0, 0)")).toBe("#000000");
  expect(hexOf("#a1b2c3")).toBe("#a1b2c3");
  expect(hexOf("red")).toBeUndefined();
  const element = {
    selector: "#save",
    tag: "button",
    classes: [],
    text: "Save",
    rect: { x: 0, y: 0, width: 10, height: 10 },
    viewport: { width: 100, height: 100 },
    computed: { padding: "8px 14px", color: "rgb(0, 0, 0)" },
    textOnly: true,
    url: "http://127.0.0.1:1/",
  };
  expect(
    tweaksOf(element, { padding: "12px 20px", color: "rgb(0, 0, 0)", text: "Save changes", margin: " " }),
  ).toEqual([
    { property: "padding", from: "8px 14px", to: "12px 20px" },
    { property: "text", from: "Save", to: "Save changes" },
  ]);
});

test("typing into the same field again replaces the text recorded before", () => {
  const field = { op: "type" as const, selector: "#name", text: "Gr", clear: true };
  const steps = withStep(withStep([{ op: "click", selector: "#edit" }], field), { ...field, text: "Grace" });
  expect(steps).toEqual([
    { op: "click", selector: "#edit" },
    { op: "type", selector: "#name", text: "Grace", clear: true },
  ]);
  // Another field, or the same one after a click, is a step of its own.
  expect(withStep(steps, { ...field, selector: "#email" })).toHaveLength(3);
  expect(withStep(withStep(steps, { op: "click", selector: "#save" }), field)).toHaveLength(4);
});
