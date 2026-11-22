/**
 * Checks a tool call's arguments against the tool's JSON Schema before anything runs, so the model gets
 * a precise message to fix its call. Covers the schema keywords cockpit's tools use: type, properties,
 * required, additionalProperties, items, enum, minimum, maximum, minItems, maxItems, minLength.
 */
import type { JsonObject, Tool, ToolCall } from "@cockpit/llm";
import { ToolError } from "./paths.ts";

type Schema = { [key: string]: unknown };

const typeOf = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
};

function matchesType(value: unknown, type: string): boolean {
  const actual = typeOf(value);
  return actual === type || (type === "number" && actual === "integer");
}

function check(value: unknown, schema: Schema, at: string, problems: string[]): void {
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0 && !types.some((t) => matchesType(value, String(t)))) {
    problems.push(`${at} must be ${types.join(" or ")}, got ${typeOf(value)}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => option === value)) {
    problems.push(`${at} must be one of ${schema.enum.map((o) => JSON.stringify(o)).join(", ")}`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum)
      problems.push(`${at} must be at least ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum)
      problems.push(`${at} must be at most ${schema.maximum}`);
  }
  if (typeof value === "string" && typeof schema.minLength === "number" && value.length < schema.minLength) {
    problems.push(`${at} must not be empty`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      problems.push(`${at} needs at least ${schema.minItems} item(s)`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      problems.push(`${at} takes at most ${schema.maxItems} item(s)`);
    const items = schema.items;
    if (items && typeof items === "object") {
      for (const [index, item] of value.entries()) check(item, items as Schema, `${at}[${index}]`, problems);
    }
  }
  if (typeOf(value) === "object") {
    const object = value as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (object[String(key)] === undefined) problems.push(`${at}.${String(key)} is required`);
    }
    for (const [key, item] of Object.entries(object)) {
      const property = properties[key];
      if (property) check(item, property, `${at}.${key}`, problems);
      else if (schema.additionalProperties === false) problems.push(`${at}.${key} is not a parameter`);
    }
  }
}

/** The call's arguments when they fit the tool's schema; a `ToolError` listing every problem otherwise. */
export function validateArguments(tool: Tool, call: ToolCall): JsonObject {
  if (call.argumentsError)
    throw new ToolError(`The arguments for ${call.name} are not valid JSON: ${call.argumentsError}`);
  const problems: string[] = [];
  check(call.arguments, tool.parameters, "arguments", problems);
  if (problems.length > 0) {
    throw new ToolError(`Invalid arguments for ${call.name}: ${problems.join("; ")}.`);
  }
  return call.arguments;
}
