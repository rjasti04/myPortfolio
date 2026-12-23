import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/** React writes text. The one place with HTML, a reply in the chat, adds nodes that were sanitised (features/chat/reply.ts). */
const noRawHtml = [
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "Render text, not HTML." },
  { selector: "MemberExpression[property.name=/^(inner|outer)HTML$/]", message: "Render text, not HTML." },
  { selector: "CallExpression[callee.property.name='insertAdjacentHTML']", message: "Render text, not HTML." },
];

export default tseslint.config(
  // Runs from the repository root, so that it reaches shared/ too.
  { ignores: ["**/dist/**", "**/dist-ssr/**", "**/playwright-report/**", "**/test-results/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2023, globals: { ...globals.browser, ...globals.node } },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      eqeqeq: "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  { files: ["apps/portfolio/src/**", "shared/**"], rules: { "no-restricted-syntax": ["error", ...noRawHtml] } },
);
