import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "playwright-report/**", "test-results/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,mjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../frontend/*",
                "**/frontend/*",
                "../../frontend/*",
                "../../../frontend/*",
                "../../../../frontend/*",
              ],
              message: "Quant (apps/quant/) is strictly isolated from Portfolio/Hunter (frontend/) per ADR-038.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "Never use dangerouslySetInnerHTML in Quant; render strings as text nodes.",
        },
        {
          selector: "MemberExpression[property.name='innerHTML']",
          message: "Never assign innerHTML in Quant.",
        },
        {
          selector: "MemberExpression[property.name='outerHTML']",
          message: "Never assign outerHTML in Quant.",
        },
        {
          selector: "CallExpression[callee.name='eval']",
          message: "Never call eval() in Quant.",
        },
      ],
    },
  },
);
