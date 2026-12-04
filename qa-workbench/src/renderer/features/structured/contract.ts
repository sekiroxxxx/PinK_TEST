export const serialize = (value: unknown) => JSON.stringify(value, null, 2);
export const displayValue = (value: unknown) =>
  value === undefined
    ? "未提供"
    : typeof value === "string"
      ? value || "空字符串"
      : typeof value === "boolean"
        ? value
          ? "开启"
          : "关闭"
        : JSON.stringify(value);
