export function formatTemplate(
  template: string,
  params?: Readonly<Record<string, string | number>>
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const val = params[key];
    return val === undefined ? match : String(val);
  });
}
