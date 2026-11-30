// Minimal JSON Schema (2020-12 subset) validator for contracts/topology.schema.json.
// Supports: type, enum, const, required, properties, additionalProperties:false, $ref (#/$defs), items,
// minLength, minimum, allOf + if/then. `format` is checked only for date-time shape.
export function validate(schema, data, root = schema, path = '$', errors = []) {
  if (schema.$ref) {
    const name = schema.$ref.replace('#/$defs/', '');
    return validate(root.$defs[name], data, root, path, errors);
  }
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if (schema.type) {
    const types = [].concat(schema.type);
    const t = typeOf(data);
    const ok = types.some((x) => x === t || (x === 'number' && (t === 'integer' || t === 'number')));
    if (!ok) { errors.push(`${path}: type ${t} not in ${types}`); return errors; }
  }
  if (schema.enum && !schema.enum.includes(data)) errors.push(`${path}: ${JSON.stringify(data)} not in enum`);
  if ('const' in schema && data !== schema.const) errors.push(`${path}: const mismatch`);
  if (typeof data === 'string') {
    if (schema.minLength && data.length < schema.minLength) errors.push(`${path}: minLength`);
    if (schema.format === 'date-time' && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(data)) errors.push(`${path}: date-time`);
  }
  if (typeof data === 'number' && 'minimum' in schema && data < schema.minimum) errors.push(`${path}: minimum`);
  if (typeOf(data) === 'object') {
    for (const k of schema.required || []) if (!(k in data)) errors.push(`${path}: missing ${k}`);
    for (const [k, v] of Object.entries(data)) {
      if (schema.properties?.[k]) validate(schema.properties[k], v, root, `${path}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${path}: additional property ${k}`);
    }
  }
  if (Array.isArray(data) && schema.items) data.forEach((v, i) => validate(schema.items, v, root, `${path}[${i}]`, errors));
  for (const sub of schema.allOf || []) {
    if (sub.if) {
      const probe = validate(sub.if, data, root, path, []);
      if (!probe.length && sub.then) validate(sub.then, data, root, path, errors);
    } else validate(sub, data, root, path, errors);
  }
  return errors;
}
