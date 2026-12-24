import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/** React writes text. Nothing in Admin renders HTML: visitor text, log lines and names are text. */
const noRawHtml = [
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "Render text, not HTML." },
  { selector: "MemberExpression[property.name=/^(inner|outer)HTML$/]", message: "Render text, not HTML." },
  { selector: "CallExpression[callee.property.name='insertAdjacentHTML']", message: "Render text, not HTML." },
  {
    selector: "CallExpression[callee.property.name=/^write(ln)?$/][callee.object.name='document']",
    message: "Render text, not HTML.",
  },
  { selector: "JSXAttribute[name.name='srcDoc']", message: "Render text, not HTML." },
  { selector: "CallExpression[callee.name='eval']", message: "No code from strings." },
  { selector: "NewExpression[callee.name='Function']", message: "No code from strings." },
  { selector: "CallExpression[callee.name='Function']", message: "No code from strings." },
  { selector: "CallExpression[callee.property.name='eval']", message: "No code from strings." },
  {
    selector: "CallExpression[callee.property.name=/^(createContextualFragment|parseFromString)$/]",
    message: "Render text, not HTML.",
  },
  {
    selector: "CallExpression[callee.name=/^set(Timeout|Interval)$/] > Literal.arguments:first-child",
    message: "No code from strings.",
  },
  {
    selector: "CallExpression[callee.name=/^set(Timeout|Interval)$/] > TemplateLiteral.arguments:first-child",
    message: "No code from strings.",
  },
  { selector: "Literal[value=/^\\s*javascript:/i]", message: "No javascript: addresses." },
  { selector: "TemplateElement[value.raw=/^\\s*javascript:/i]", message: "No javascript: addresses." },
];

export default tseslint.config(
  // Runs from the repository root, so that it reaches shared/ too.
  { ignores: ["**/dist/**", "**/playwright-report/**", "**/test-results/**"] },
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
  { files: ["apps/admin/src/**", "shared/**"], rules: { "no-restricted-syntax": ["error", ...noRawHtml] } },
);
