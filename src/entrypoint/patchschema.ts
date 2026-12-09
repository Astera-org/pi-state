// Adapts an agentstate `Schema` into the JSON Schema of the state patch, sent in P: one
// property per declared key, each type unioned with `null` (null deletes a key; see
// merge.ts), a list also carrying `maxItems`, and `additionalProperties: false` for the
// closed key set.

import { declaredKeys, Kind, type Schema, schemaCap } from "../agentstate/index.js";

/** The JSON types a list item may take: every kind except array, since an array may
 * appear only at a declared list key (agentstate's NestedListError). */
const LIST_ITEM_TYPES = ["string", "number", "boolean", "object", "null"];

function jsonSchemaType(kind: Schema["keys"][string]["type"]): string {
	switch (kind) {
		case Kind.Bool:
			return "boolean";
		case Kind.List:
			return "array";
		default:
			return kind;
	}
}

/** One declared key's JSON Schema property. */
function patchProperty(field: Schema["keys"][string]): Record<string, unknown> {
	const prop: Record<string, unknown> = { type: [jsonSchemaType(field.type), "null"] };
	const desc = (field.desc ?? "").trim();
	if (desc !== "") prop.description = desc;
	if (field.type === Kind.List) {
		prop.maxItems = field.maxItems;
		prop.items = { type: LIST_ITEM_TYPES };
	}
	return prop;
}

/** The patch's schema: the declared key set, closed. */
export function patchSchema(schema: Schema): Record<string, unknown> {
	const properties: Record<string, unknown> = {};
	for (const name of declaredKeys(schema)) properties[name] = patchProperty(schema.keys[name]);
	return {
		type: "object",
		description:
			"the keys to set. A null value DELETES its key. The property set here is CLOSED — a key not listed is refused.",
		properties,
		additionalProperties: false,
	};
}

/** The patch schema and Σ's byte cap, as P states them. */
export function patchSchemaText(schema: Schema): string {
	return `The state patch's JSON Schema: ${JSON.stringify(patchSchema(schema))}\nΣ, as compact JSON, holds at most ${schemaCap(schema)} bytes.`;
}
