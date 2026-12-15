// Shared by test files only; never import from app code (verify:no-fixtures).
export const USER = "00000000-0000-4000-8000-000000000001";
export const OTHER = "00000000-0000-4000-8000-000000000002";

export const presetCategory = (id: string, name: string) => ({
  id, user_id: null, name, color: "#111111", icon: "tag", is_preset: true, created_at: "2020-01-01",
});
