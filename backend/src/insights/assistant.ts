type Ingredient = { id: string; name: string; unit: string };

type Unit = { code: string; dimension: string };

const normalize = (text: string) => text.normalize('NFC').trim().toLocaleLowerCase('vi');

export function suggestRecipe(text: string, ingredients: Ingredient[], units: Unit[]) {
  const warnings: string[] = [];

  const suggestions = text.split(/[;\n,]+/).flatMap((entry, index) => {
    const row = entry.trim();

    if (!row) return [];
    const match = /^(\d+(?:\.\d+)?)\s*([\p{L}]+)\s+(.+)$/u.exec(row);

    if (!match || !Number.isFinite(Number(match[1])) || Number(match[1]) <= 0) {
      warnings.push(`Dòng ${index + 1}: nhập theo mẫu 30g trà.`);

      return [];
    }

    const quantity = Number(match[1]);
    const unit = units.find((candidate) => candidate.code === normalize(match[2]));
    const name = normalize(match[3]);
    const matched = ingredients.filter((ingredient) => normalize(ingredient.name) === name);
    const ingredient = matched.length === 1 ? matched[0] : undefined;
    const canonical = units.find((candidate) => candidate.code === ingredient?.unit);
    const compatible = Boolean(unit && canonical && canonical.dimension === unit.dimension);

    if (!ingredient || !compatible) warnings.push(`Dòng ${index + 1}: cần xác nhận nguyên liệu hoặc đơn vị.`);

    return [{ ingredientId: ingredient?.id ?? null, ingredientName: ingredient?.name ?? null, quantity,
      unit: unit?.code ?? null, confidence: ingredient && compatible ? 1 : 0 }];
  });

  return { suggestions, warnings, requiresApproval: true, mode: 'LOCAL_RULES' };
}
