// Checks modules.d.ts against the JavaScript it declares, so the two can't
// drift apart unnoticed. For each module declared there, every value it
// declares has to be one the JavaScript exports, and:
//
// - a function takes the parameters the JavaScript's does, by name and in order;
// - an options object names the options the JavaScript reads (destructures, or
//   reads as `options.name`), no more and no fewer;
// - a constant typed as a literal (or a list of them) has that value.
//
// It reads the JavaScript with TypeScript's parser and checker (resolving
// re-exports), and imports it to compare constants.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '../..');
const declarationsFile = path.join(pkg, 'modules.d.ts');

/**
 * Options a function reads that callers must not pass, each with its reason.
 * The function reads them only to refuse them with a message, so they aren't
 * declared. Keyed `module#function`.
 */
const REFUSED_OPTIONS = {
  '@volto-hydra/helpers#expandTemplatesSync': {
    idFieldMap: 'refused: it expands one list per call, so it takes that list\'s idField',
  },
  '@volto-hydra/helpers#expandListingBlocks': {
    defaultItemType: 'refused: a listing stores its item type when edited',
  },
};

/**
 * Options a function reads that are its own business, not its callers'.
 * Keyed `module#function`.
 */
const INTERNAL_OPTIONS = {
  '@volto-hydra/helpers#expandTemplatesSync': {
    firstInsert: "the admin's, when an author applies a layout (LayoutSelector)",
    keepEmptySlots: "the admin's merge (mergeTemplatesIntoPage): a frontend's leaves empty slots out",
    missingTemplates: "the admin's, to keep a missing template's blocks editable (inka#987); a frontend gets the not-found error",
  },
  '@volto-hydra/helpers#expandTemplates': {
    missingTemplates: "the admin's, to keep a missing template's blocks editable (inka#987); a frontend gets the not-found error",
  },
};

const problems = [];
const problem = (where, message) => problems.push(`${where}: ${message}`);
// Declared options objects whose reads the check couldn't follow, so their
// options aren't compared. Listed on every run, so a gap is visible.
const unfollowed = [];

// The declared side.
const compilerOptions = {
  strict: true,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
};
const declProgram = ts.createProgram([declarationsFile, path.join(pkg, 'index.d.ts')], compilerOptions);
const dc = declProgram.getTypeChecker();
const declSource = declProgram.getSourceFile(declarationsFile);
const declaredModules = declSource.statements
  .filter((s) => ts.isModuleDeclaration(s) && ts.isStringLiteral(s.name))
  .map((s) => ({ name: s.name.text, symbol: dc.getSymbolAtLocation(s.name) }));

if (!declaredModules.length) problem('modules.d.ts', 'declares no modules');

// The implementation side: each declared module's JavaScript, as resolved
// through its package's exports.
const jsFiles = new Map(
  declaredModules.map(({ name }) => [name, fs.realpathSync(fileURLToPath(import.meta.resolve(name)))]),
);
const implProgram = ts.createProgram([...new Set(jsFiles.values())], {
  ...compilerOptions,
  allowJs: true,
  checkJs: false,
});
const ic = implProgram.getTypeChecker();

const resolveAlias = (checker, symbol) =>
  symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

/** The JavaScript function a symbol is, or null. */
function implFunction(symbol) {
  for (const decl of symbol.declarations ?? []) {
    if (ts.isFunctionDeclaration(decl)) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
      const init = decl.initializer;
      if (ts.isFunctionExpression(init) || ts.isArrowFunction(init)) return init;
    }
    if (ts.isClassDeclaration(decl)) return decl;
  }
  return null;
}

/** The function a call or `new` goes to, when the checker can tell. */
function callee(call) {
  const expr = call.expression;
  let symbol = resolveAlias(ic, ic.getSymbolAtLocation(ts.isPropertyAccessExpression(expr) ? expr.name : expr));
  for (const decl of symbol?.declarations ?? []) {
    if (ts.isClassDeclaration(decl)) return decl.members.find(ts.isConstructorDeclaration) ?? null;
    if (ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer) {
      const init = decl.initializer;
      if (ts.isFunctionExpression(init) || ts.isArrowFunction(init)) return init;
    }
  }
  return null;
}

/**
 * The option names a function reads from one parameter: the names it
 * destructures from it (in the parameter itself, or `const { … } = param` in
 * its body), the `param.name` / `param?.name` and `'name' in param` it reads,
 * and what the functions it passes the parameter on to read.
 *
 * `complete` is false when it also uses the parameter in a way that can't be
 * followed (spreads it, stores it, passes it where the checker can't tell), and
 * `unfollowed` says where. The names found are still read, so they're still
 * checked against what's declared; only "declared but never read" needs them all.
 */
function optionsRead(fn, param, seen = new Set()) {
  const result = { names: new Set(), complete: true, unfollowed: null };
  if (seen.has(param)) return result;
  seen.add(param);
  const { names } = result;
  const incomplete = (node, why) => {
    result.complete = false;
    if (!result.unfollowed) {
      const source = node.getSourceFile();
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      result.unfollowed = `${why} (${path.basename(source.fileName)}:${line + 1})`;
    }
  };
  const fromPattern = (pattern) => {
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) incomplete(element, 'a rest element');
      else names.add((element.propertyName ?? element.name).getText());
    }
  };
  if (ts.isObjectBindingPattern(param.name)) {
    fromPattern(param.name);
    return result;
  }
  if (!ts.isIdentifier(param.name)) {
    incomplete(param, 'an array parameter');
    return result;
  }
  const id = param.name.text;
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === id && node !== param.name) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        names.add(parent.name.text);
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isObjectBindingPattern(parent.name)) {
        fromPattern(parent.name);
      } else if (
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        parent.right === node &&
        ts.isStringLiteral(parent.left)
      ) {
        names.add(parent.left.text);
      } else if (
        // `options = {}`-style reassignments, `if (!options)`, `typeof options`, `options ? …` read nothing.
        (ts.isBinaryExpression(parent) && parent.left === node) ||
        ts.isPrefixUnaryExpression(parent) ||
        ts.isTypeOfExpression(parent) ||
        (ts.isConditionalExpression(parent) && parent.condition === node) ||
        (ts.isIfStatement(parent) && parent.expression === node)
      ) {
        // nothing read
      } else if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(node)) {
        // Passed on whole: what the receiving parameter reads is read from this one.
        const target = callee(parent);
        const targetParam = target?.parameters[parent.arguments.indexOf(node)];
        if (!targetParam) {
          incomplete(node, `passed to \`${parent.expression.getText()}\`, which can't be followed`);
        } else {
          const further = optionsRead(target, targetParam, seen);
          for (const name of further.names) names.add(name);
          if (!further.complete) {
            result.complete = false;
            result.unfollowed ??= further.unfollowed;
          }
        }
      } else {
        incomplete(node, `\`${parent.getText().slice(0, 60)}\``);
      }
    }
    ts.forEachChild(node, visit);
  };
  if (fn.body) visit(fn.body);
  return result;
}

/**
 * A declared parameter's property names, or null when it isn't a plain object
 * type or takes any key (an index signature). `bag`: it's an options object
 * (named `options`, or of a type named `…Options`), so every option it
 * declares should be one the function reads. A data parameter (a block, a
 * query) declares what the data holds, which a function needn't read all of.
 */
function declaredOptions(paramDecl) {
  const type = dc.getNonNullableType(dc.getTypeAtLocation(paramDecl));
  if (type.isUnion() || type.flags & ts.TypeFlags.Any || type.flags & ts.TypeFlags.Unknown) return null;
  if (!(type.flags & ts.TypeFlags.Object) || dc.isArrayType(type) || dc.isTupleType(type)) return null;
  if (dc.getSignaturesOfType(type, ts.SignatureKind.Call).length) return null;
  if (type.getStringIndexType()) return null;
  const props = type.getProperties();
  if (!props.length) return null;
  const typeName = paramDecl.type && ts.isTypeReferenceNode(paramDecl.type) ? paramDecl.type.typeName.getText() : null;
  const bag = /options$/i.test(paramDecl.name.getText()) || /Options$/.test(typeName ?? '');
  return { names: new Set(props.map((p) => p.name)), bag };
}

/** The value a declared constant's type pins down, or undefined when it doesn't. */
function literalValue(type) {
  if (type.isStringLiteral() || type.isNumberLiteral()) return { value: type.value };
  if (type.flags & ts.TypeFlags.BooleanLiteral) return { value: type.intrinsicName === 'true' };
  if (dc.isTupleType(type)) {
    const parts = dc.getTypeArguments(type).map(literalValue);
    return parts.every(Boolean) ? { value: parts.map((p) => p.value) } : undefined;
  }
  if (dc.isArrayType(type)) {
    const [element] = dc.getTypeArguments(type);
    const members = element.isUnion() ? element.types : [element];
    const parts = members.map(literalValue);
    return parts.every(Boolean) ? { set: parts.map((p) => p.value) } : undefined;
  }
  return undefined;
}

for (const { name, symbol } of declaredModules) {
  const jsFile = jsFiles.get(name);
  const implSource = implProgram.getSourceFile(jsFile);
  const implModule = ic.getSymbolAtLocation(implSource);
  if (!implModule) {
    problem(name, `${path.relative(pkg, jsFile)} is not a module`);
    continue;
  }
  const implExports = new Map(ic.getExportsOfModule(implModule).map((s) => [s.name, s]));
  const runtime = await import(name);

  for (const exported of dc.getExportsOfModule(symbol)) {
    const declSymbol = resolveAlias(dc, exported);
    if (!(declSymbol.flags & ts.SymbolFlags.Value)) continue; // a type: nothing in the JavaScript to compare
    const where = `${name}#${exported.name}`;
    const implSymbol = resolveAlias(ic, implExports.get(exported.name));
    if (!implSymbol) {
      problem(where, 'declared, but the JavaScript has no such export');
      continue;
    }
    if (!(exported.name in runtime)) {
      problem(where, 'declared, but importing the module gives no such export');
      continue;
    }

    const declType = dc.getTypeOfSymbol(declSymbol);
    const signatures = dc.getSignaturesOfType(declType, ts.SignatureKind.Call);

    if (signatures.length) {
      const fn = implFunction(implSymbol);
      if (!fn || typeof runtime[exported.name] !== 'function') {
        problem(where, 'declared as a function, but the JavaScript export is not one');
        continue;
      }
      if (ts.isClassDeclaration(fn)) continue;
      const implParams = fn.parameters;
      const widest = Math.max(...signatures.map((s) => s.parameters.length));
      if (widest !== implParams.length) {
        problem(
          where,
          `declared with ${widest} parameter(s), the JavaScript takes ${implParams.length} ` +
            `(${implParams.map((p) => p.name.getText()).join(', ')})`,
        );
        continue;
      }
      // Compare names and options against the signature that takes them all.
      const full = signatures.find((s) => s.parameters.length === widest);
      full.parameters.forEach((declParam, index) => {
        const implParam = implParams[index];
        const paramDecl = declParam.valueDeclaration;
        if (ts.isIdentifier(implParam.name) && signatures.length === 1 && implParam.name.text !== declParam.name) {
          problem(where, `parameter ${index + 1} is "${declParam.name}" here and "${implParam.name.text}" in the JavaScript`);
        }
        const declared = declaredOptions(paramDecl);
        if (!declared) return;
        const read = optionsRead(fn, implParam);
        const refused = REFUSED_OPTIONS[where] ?? {};
        const internal = INTERNAL_OPTIONS[where] ?? {};
        for (const option of read.names) {
          if (!declared.names.has(option) && !(option in refused) && !(option in internal)) {
            problem(where, `the JavaScript reads option "${option}" of "${declParam.name}", which isn't declared`);
          }
        }
        if (!declared.bag) return;
        if (!read.complete) {
          unfollowed.push(`${where} (${declParam.name}): ${read.unfollowed}`);
          return;
        }
        for (const option of declared.names) {
          if (!read.names.has(option)) {
            problem(where, `option "${option}" of "${declParam.name}" is declared, but the JavaScript doesn't read it`);
          }
        }
      });
      continue;
    }

    const expected = literalValue(declType);
    if (!expected) continue;
    const actual = runtime[exported.name];
    if ('value' in expected && JSON.stringify(actual) !== JSON.stringify(expected.value)) {
      problem(where, `declared as ${JSON.stringify(expected.value)}, the JavaScript's is ${JSON.stringify(actual)}`);
    }
    if ('set' in expected) {
      const a = [...new Set(actual)].sort();
      const e = [...new Set(expected.set)].sort();
      if (JSON.stringify(a) !== JSON.stringify(e)) {
        problem(where, `declared as one of ${JSON.stringify(e)}, the JavaScript's are ${JSON.stringify(a)}`);
      }
    }
  }
}

if (unfollowed.length) {
  console.log(`Options not compared (the JavaScript passes them where this check can't follow):`);
  for (const u of unfollowed) console.log(`  ${u}`);
}
if (problems.length) {
  console.error(`modules.d.ts has drifted from the JavaScript it declares (${problems.length}):\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error('\nChange modules.d.ts (or the JavaScript) so they agree.');
  process.exit(1);
}
console.log(`modules.d.ts agrees with the JavaScript of ${declaredModules.length} modules.`);
