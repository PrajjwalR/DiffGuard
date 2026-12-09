import ts from 'typescript';
import { createLineIndex } from './line-index.js';
import type { Declaration, FileAnalysis, ImportRef } from './types.js';

function scriptKindFor(path: string): ts.ScriptKind {
  const lower = path.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(lower)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function hasExportModifier(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

const isFunctionLike = (node: ts.Node | undefined) =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/**
 * Syntax-only analysis of JavaScript/TypeScript using the TypeScript parser.
 * No type checking, no module resolution, no code execution. Collects imports
 * (ES modules, re-exports, `require`, dynamic `import()`), top-level
 * declarations and class members, and identifier usage by line.
 */
export function analyzeTypeScript(path: string, text: string): FileAnalysis {
  const source = ts.createSourceFile(
    path || 'file.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(path),
  );
  const lineAt = createLineIndex(text);
  const startLine = (node: ts.Node) => lineAt(node.getStart(source));
  const endLine = (node: ts.Node) => lineAt(Math.max(node.getStart(source), node.getEnd() - 1));

  const imports: ImportRef[] = [];
  const declarations: Declaration[] = [];
  /** Identifier nodes that name a declaration or an import binding; not usages. */
  const bindingNames = new Set<ts.Node>();
  const localExports = new Set<string>();
  const exportedNodes = new Set<Declaration>();

  const declare = (
    nameNode: ts.Node | undefined,
    name: string,
    kind: string,
    range: ts.Node,
    exported: boolean,
  ) => {
    if (nameNode) bindingNames.add(nameNode);
    const declaration = {
      name,
      kind,
      startLine: startLine(range),
      endLine: endLine(range),
      exported,
    };
    declarations.push(declaration);
    if (exported) exportedNodes.add(declaration);
  };

  for (const statement of source.statements) {
    const exported = hasExportModifier(statement);

    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings: ImportRef['bindings'] = [];
      const clause = statement.importClause;
      if (clause?.name) {
        bindingNames.add(clause.name);
        bindings.push({ imported: 'default', local: clause.name.text });
      }
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) {
        bindingNames.add(named.name);
        bindings.push({ imported: '*', local: named.name.text });
      } else if (named) {
        for (const element of named.elements) {
          bindingNames.add(element.name);
          if (element.propertyName) bindingNames.add(element.propertyName);
          bindings.push({
            imported: (element.propertyName ?? element.name).text,
            local: element.name.text,
          });
        }
      }
      imports.push({
        specifier: statement.moduleSpecifier.text,
        bindings,
        line: startLine(statement),
      });
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const bindings =
          clause && ts.isNamedExports(clause)
            ? clause.elements.map((element) => ({
                imported: (element.propertyName ?? element.name).text,
                local: element.name.text,
              }))
            : [{ imported: '*', local: '*' }];
        clause?.forEachChild((child) => {
          child.forEachChild((name) => bindingNames.add(name));
        });
        imports.push({
          specifier: statement.moduleSpecifier.text,
          bindings,
          line: startLine(statement),
        });
      } else if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          localExports.add((element.propertyName ?? element.name).text);
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteral(statement.moduleReference.expression)
    ) {
      bindingNames.add(statement.name);
      imports.push({
        specifier: statement.moduleReference.expression.text,
        bindings: [{ imported: '*', local: statement.name.text }],
        line: startLine(statement),
      });
    } else if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
      localExports.add(statement.expression.text);
    } else if (ts.isFunctionDeclaration(statement)) {
      declare(statement.name, statement.name?.text ?? 'default', 'function', statement, exported);
    } else if (ts.isClassDeclaration(statement)) {
      declare(statement.name, statement.name?.text ?? 'default', 'class', statement, exported);
      for (const member of statement.members) {
        const name = member.name;
        if (!name || !(ts.isIdentifier(name) || ts.isPrivateIdentifier(name))) continue;
        const isMethod =
          ts.isMethodDeclaration(member) ||
          ts.isGetAccessor(member) ||
          ts.isSetAccessor(member) ||
          (ts.isPropertyDeclaration(member) && isFunctionLike(member.initializer));
        if (isMethod) declare(name, name.text, 'method', member, exported);
      }
    } else if (ts.isInterfaceDeclaration(statement)) {
      declare(statement.name, statement.name.text, 'interface', statement, exported);
    } else if (ts.isTypeAliasDeclaration(statement)) {
      declare(statement.name, statement.name.text, 'type', statement, exported);
    } else if (ts.isEnumDeclaration(statement)) {
      declare(statement.name, statement.name.text, 'enum', statement, exported);
    } else if (ts.isVariableStatement(statement)) {
      const list = statement.declarationList.declarations;
      for (const declaration of list) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const kind = isFunctionLike(declaration.initializer) ? 'function' : 'variable';
        declare(
          declaration.name,
          declaration.name.text,
          kind,
          list.length === 1 ? statement : declaration,
          exported,
        );
      }
    } else if (ts.isExpressionStatement(statement)) {
      // CommonJS: `module.exports = { a, b }` and `exports.a = …` / `module.exports.a = …`.
      const expression = statement.expression;
      if (ts.isBinaryExpression(expression) && ts.isPropertyAccessExpression(expression.left)) {
        const target = expression.left.getText(source);
        if (target === 'module.exports' && ts.isObjectLiteralExpression(expression.right)) {
          for (const property of expression.right.properties) {
            if (property.name && ts.isIdentifier(property.name))
              localExports.add(property.name.text);
          }
        } else if (/^(module\.)?exports\.\w+$/.test(target)) {
          localExports.add(expression.left.name.text);
        }
      }
    }
  }

  const references = new Map<string, number[]>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const [argument] = node.arguments;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (argument && ts.isStringLiteralLike(argument) && (isRequire || isDynamicImport)) {
        imports.push({
          specifier: argument.text,
          bindings: requireBindings(node),
          line: startLine(node),
        });
      }
    }
    if (ts.isIdentifier(node) && !bindingNames.has(node)) {
      const lines = references.get(node.text) ?? [];
      const line = startLine(node);
      if (lines[lines.length - 1] !== line) lines.push(line);
      references.set(node.text, lines);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  for (const declaration of declarations) {
    if (!exportedNodes.has(declaration) && localExports.has(declaration.name)) {
      declaration.exported = true;
    }
  }

  return { analyzed: true, imports, declarations, references };
}

/** Bindings for `const x = require('m')` and `const { a, b: c } = require('m')`. */
function requireBindings(call: ts.CallExpression): ImportRef['bindings'] {
  const parent = call.parent;
  if (!ts.isVariableDeclaration(parent)) return [{ imported: '*', local: '*' }];
  if (ts.isIdentifier(parent.name)) return [{ imported: '*', local: parent.name.text }];
  if (ts.isObjectBindingPattern(parent.name)) {
    return parent.name.elements.flatMap((element) => {
      if (!ts.isIdentifier(element.name)) return [];
      const imported =
        element.propertyName && ts.isIdentifier(element.propertyName)
          ? element.propertyName.text
          : element.name.text;
      return [{ imported, local: element.name.text }];
    });
  }
  return [{ imported: '*', local: '*' }];
}
