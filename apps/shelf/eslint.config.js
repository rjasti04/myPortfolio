import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

const TEXT = "Render text, not HTML.";
const NO_CODE = "No code from strings.";
const NO_STYLE = "The policy refuses style attributes in the served HTML. Use a class or an SVG attribute.";

/** React writes text. Nothing here renders HTML: what a visitor pastes is shown as text (R5). */
const forbidden = [
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: TEXT },
  { selector: "JSXAttribute[name.name='srcDoc']", message: TEXT },
  { selector: "JSXAttribute[name.name='style']", message: NO_STYLE },
  { selector: "MemberExpression[property.name=/^(inner|outer)HTML$/]", message: TEXT },
  { selector: "CallExpression[callee.property.name='insertAdjacentHTML']", message: TEXT },
  { selector: "CallExpression[callee.property.name=/^(createContextualFragment|parseFromString)$/]", message: TEXT },
  {
    selector: "CallExpression[callee.property.name=/^write(ln)?$/][callee.object.name='document']",
    message: TEXT,
  },
  { selector: "CallExpression[callee.name='eval']", message: NO_CODE },
  { selector: "CallExpression[callee.property.name='eval']", message: NO_CODE },
  { selector: "NewExpression[callee.name='Function']", message: NO_CODE },
  { selector: "CallExpression[callee.name='Function']", message: NO_CODE },
  {
    selector: "CallExpression[callee.name=/^set(Timeout|Interval)$/] > Literal.arguments:first-child",
    message: NO_CODE,
  },
  { selector: "Literal[value=/^\\s*javascript:/i]", message: "No javascript: addresses." },
  { selector: "TemplateElement[value.raw=/^\\s*javascript:/i]", message: "No javascript: addresses." },
];

export default tseslint.config(
  { ignores: ["dist/**", "dist-ssr/**", "playwright-report/**", "test-results/**"] },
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
  { files: ["src/**"], rules: { "no-restricted-syntax": ["error", ...forbidden] } },
);
