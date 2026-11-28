import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "data/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Frontend must stay isolated: only the generated openapi.json links it to the backend.
    files: ["frontend/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [
        { group: ["**/backend/**", "@app/*"], message: "frontend must not import from backend" },
      ] }],
    },
  },
);
