const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const root = path.join(__dirname, '..');

// Embedded body grammars (JSON, XML, JS) ship with VS Code, not with this
// extension. Load them from a local VS Code install when one can be found.
function findBuiltinExtensionsDir() {
  const override = process.env.VSCODE_EXTENSIONS_DIR;

  if (override)
    return fs.existsSync(path.join(override, 'json', 'syntaxes')) ? override : null;

  const installs = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code'),
    'C:\\Program Files\\Microsoft VS Code',
    '/usr/share/code',
    '/Applications/Visual Studio Code.app/Contents/Resources/app',
  ];

  for (const install of installs) {
    const candidates = [path.join(install, 'resources', 'app', 'extensions'), path.join(install, 'extensions')];

    if (fs.existsSync(install)) {
      for (const entry of fs.readdirSync(install)) {
        candidates.push(path.join(install, entry, 'resources', 'app', 'extensions'));
      }
    }

    const found = candidates.find((dir) => fs.existsSync(path.join(dir, 'json', 'syntaxes')));

    if (found)
      return found;
  }

  return null;
}

const builtinDir = findBuiltinExtensionsDir();
const grammarFiles = {
  'source.http': path.join(root, 'syntaxes', 'http.tmLanguage.json'),
};

if (builtinDir) {
  grammarFiles['source.json'] = path.join(builtinDir, 'json', 'syntaxes', 'JSON.tmLanguage.json');
  grammarFiles['text.xml'] = path.join(builtinDir, 'xml', 'syntaxes', 'xml.tmLanguage.json');
  grammarFiles['source.js'] = path.join(builtinDir, 'javascript', 'syntaxes', 'JavaScript.tmLanguage.json');
}

const hasEmbedded = Boolean(builtinDir);
const needsEmbedded = { skip: !hasEmbedded && 'VS Code built-in grammars not found' };

async function loadGrammar() {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));

  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));

  const registry = new vsctm.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
      createOnigString: (s) => new oniguruma.OnigString(s),
    }),
    loadGrammar: async (scopeName) => {
      const file = grammarFiles[scopeName];

      if (!file || !fs.existsSync(file))
        return null;

      return vsctm.parseRawGrammar(fs.readFileSync(file, 'utf8'), file);
    },
  });

  return registry.loadGrammar('source.http');
}

const grammarPromise = loadGrammar();

async function tokenize(text) {
  const grammar = await grammarPromise;

  let state = vsctm.INITIAL;

  return text.split('\n').map((line) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    
    return result.tokens.map((t) => ({
      text: line.slice(t.startIndex, t.endIndex),
      scopes: t.scopes,
    }));
  });
}

// Scopes of the first token on `lineNo` whose text contains `needle`.
function scopesOf(lines, lineNo, needle) {
  const token = lines[lineNo].find((t) => t.text.includes(needle));
  assert.ok(token, `no token containing ${JSON.stringify(needle)} on line ${lineNo}: ${JSON.stringify(lines[lineNo].map((t) => t.text))}`);
  return token.scopes;
}

function hasScope(lines, lineNo, needle, scope) {
  const scopes = scopesOf(lines, lineNo, needle);
  assert.ok(
    scopes.some((s) => s === scope || s.split(' ').includes(scope) || s.startsWith(scope + '.')),
    `${JSON.stringify(needle)} on line ${lineNo} lacks ${scope}: ${scopes.join(' | ')}`,
  );
}

function lacksScope(lines, lineNo, needle, scope) {
  const scopes = scopesOf(lines, lineNo, needle);
  assert.ok(
    !scopes.some((s) => s.split(' ').some((part) => part === scope || part.startsWith(scope + '.'))),
    `${JSON.stringify(needle)} on line ${lineNo} unexpectedly has ${scope}: ${scopes.join(' | ')}`,
  );
}

test('request line, query string and HTTP version', async () => {
  const l = await tokenize('GET {{host}}/users?expand=roles&x=1 HTTP/1.1');
  hasScope(l, 0, 'GET', 'keyword.other.method.http');
  hasScope(l, 0, 'host', 'variable.other.readwrite.http');
  hasScope(l, 0, '{{', 'punctuation.definition.template-expression.begin.http');
  hasScope(l, 0, '/users', 'string.unquoted.url.http');
  hasScope(l, 0, 'expand', 'entity.other.attribute-name.query.http');
  hasScope(l, 0, '&', 'punctuation.separator.query.parameter.http');
  hasScope(l, 0, 'HTTP/1.1', 'constant.language.http-version.http');
});

test('methods are case-insensitive', async () => {
  const l = await tokenize([
    'get https://x/a',                     // 0
    '###',                                 // 1
    'Post https://x/b HTTP/1.1',           // 2
    '###',                                 // 3
    'webSocket wss://x/c',                 // 4
  ].join('\n'));
  hasScope(l, 0, 'get', 'keyword.other.method.http');
  hasScope(l, 0, '/a', 'string.unquoted.url.http');
  hasScope(l, 2, 'Post', 'keyword.other.method.http');
  hasScope(l, 2, 'HTTP/1.1', 'constant.language.http-version.http');
  hasScope(l, 4, 'webSocket', 'keyword.other.method.http');
});

test('QUERY method', async () => {
  const l = await tokenize([
    'QUERY https://x/search HTTP/1.1',     // 0
    'Content-Type: application/json',      // 1
    '###',                                 // 2
    'query https://x/b',                   // 3
  ].join('\n'));
  hasScope(l, 0, 'QUERY', 'keyword.other.method.http');
  hasScope(l, 0, '/search', 'string.unquoted.url.http');
  hasScope(l, 0, 'HTTP/1.1', 'constant.language.http-version.http');
  hasScope(l, 1, 'Content-Type', 'support.type.property-name.header.http');
  hasScope(l, 3, 'query', 'keyword.other.method.http');
});

test('{{ needs a matching }} with no braces in between', async () => {
  const l = await tokenize('GET https://x/{{a}b}}/{{ok}}');
  lacksScope(l, 0, 'a}b', 'meta.template.expression.http');
  hasScope(l, 0, 'ok', 'variable.other.readwrite.http');
});

test('runs of spaces stay in the captures they belong to', async () => {
  const l = await tokenize([
    'GET https://x/a   b   HTTP/1.1   ',   // 0
    'H:   a   b   ',                       // 1
    '###   title   x   ',                  // 2
  ].join('\n'));
  hasScope(l, 0, 'https://x/a   b', 'string.unquoted.url.http');
  hasScope(l, 0, 'HTTP/1.1', 'constant.language.http-version.http');
  hasScope(l, 1, 'a   b', 'string.unquoted.header-value.http');
  hasScope(l, 2, 'title   x', 'entity.name.section.http');
});

// Each of these used to take 0.1 to 3 s (quadratic backtracking).
test('long lines tokenize in linear time', async () => {
  const spaces = ' '.repeat(20000);
  const cases = {
    'unclosed {{ in a URL': 'GET https://x/' + '{{'.repeat(10000),
    'unclosed {{ in a header': 'GET https://x\nH: ' + '{{a'.repeat(7000),
    'spaces in a request line': `GET https://x${spaces}y`,
    'spaces in a URL-only line': `https://x${spaces}y`,
    'spaces in a separator': `### a${spaces}b`,
    'spaces in a header': `GET https://x\nH: a${spaces}b`,
    'spaces in a file variable': `@v = a${spaces}b`,
    'spaces in a query continuation': `GET https://x\n  ?a=b${spaces}c`,
    'spaces in a file reference': `POST https://x\n\n< a${spaces}b`,
    'spaces in a response handler path': `GET https://x\n> a${spaces}b`,
  };

  await tokenize('');

  for (const [name, text] of Object.entries(cases)) {
    const start = performance.now();
    await tokenize(text);
    const ms = performance.now() - start;
    assert.ok(ms < 500, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test('URL-only request line', async () => {
  const l = await tokenize('https://example.com/health\nAccept: */*');
  hasScope(l, 0, 'https://example.com/health', 'string.unquoted.url.http');
  hasScope(l, 1, 'Accept', 'support.type.property-name.header.http');
});

test('separators, comments, directives and file variables', async () => {
  const l = await tokenize([
    '@baseUrl = https://{{domain}}/api',
    '### Create user',
    '# @name createUser',
    '// @prompt password Your password',
    '# @no-redirect',
    '# plain comment',
    '// slash comment',
  ].join('\n'));
  hasScope(l, 0, 'baseUrl', 'variable.other.definition.http');
  hasScope(l, 0, '=', 'keyword.operator.assignment.http');
  hasScope(l, 0, 'https://', 'string.unquoted.variable-value.http');
  hasScope(l, 0, 'domain', 'variable.other.readwrite.http');
  hasScope(l, 1, '###', 'keyword.control.separator.http');
  hasScope(l, 1, 'Create user', 'entity.name.section.http');
  hasScope(l, 2, '@name', 'keyword.other.directive.http');
  hasScope(l, 2, 'createUser', 'entity.name.function.request.http');
  hasScope(l, 3, '@prompt', 'keyword.other.directive.http');
  hasScope(l, 3, 'password', 'variable.other.readwrite.http');
  hasScope(l, 4, '@no-redirect', 'keyword.other.directive.http');
  hasScope(l, 5, 'plain comment', 'comment.line.number-sign.http');
  hasScope(l, 6, 'slash comment', 'comment.line.double-slash.http');
});

test('headers and multi-line query continuation', async () => {
  const l = await tokenize([
    'GET https://x/search',
    '    ?q=http',
    '    &page={{page}}',
    'Authorization: Bearer {{token}}',
  ].join('\n'));
  hasScope(l, 1, 'q', 'entity.other.attribute-name.query.http');
  hasScope(l, 2, '&', 'punctuation.separator.query.parameter.http');
  hasScope(l, 2, 'page', 'entity.other.attribute-name.query.http');
  hasScope(l, 3, 'Authorization', 'support.type.property-name.header.http');
  hasScope(l, 3, 'Bearer', 'string.unquoted.header-value.http');
  hasScope(l, 3, 'token', 'variable.other.readwrite.http');
});

test('system variables with arguments', async () => {
  const l = await tokenize('GET https://x/{{$randomInt 1 10}}/{{login.response.body.$.id}}');
  hasScope(l, 0, '$randomInt', 'variable.language.system.http');
  hasScope(l, 0, '1', 'constant.numeric.http');
  hasScope(l, 0, 'login', 'variable.other.readwrite.http');
  lacksScope(l, 0, 'id', 'variable.language.system.http');
});

test('JSON body is embedded, keeps variables, and stops at ###', needsEmbedded, async () => {
  const l = await tokenize([
    'POST https://x/users',             // 0
    'Content-Type: application/json',   // 1
    '',                                 // 2
    '{',                                // 3
    '  "id": "{{$guid}}",',             // 4
    '  "n": {{age}},',                  // 5
    '  "broken": "unterminated',        // 6
    '###',                              // 7
    'GET https://x/next',               // 8
  ].join('\n'));
  hasScope(l, 3, '{', 'meta.embedded.block.json');
  hasScope(l, 4, '$guid', 'variable.language.system.http');
  hasScope(l, 5, 'age', 'variable.other.readwrite.http');
  hasScope(l, 5, '{{', 'meta.embedded.block.json');
  hasScope(l, 7, '###', 'keyword.control.separator.http');
  lacksScope(l, 7, '###', 'meta.embedded.block.json');
  hasScope(l, 8, 'GET', 'keyword.other.method.http');
  hasScope(l, 4, 'id', 'support.type.property-name.json');
});

test('response handler script and redirect after a body', needsEmbedded, async () => {
  const l = await tokenize([
    'POST https://x',             // 0
    '',                           // 1
    '{ "a": 1 }',                 // 2
    '',                           // 3
    '> {%',                       // 4
    '  client.global.set("t", response.body.token);', // 5
    '%}',                         // 6
    '>> ./out.json',              // 7
  ].join('\n'));
  hasScope(l, 4, '>', 'keyword.operator.script.http');
  hasScope(l, 4, '{%', 'punctuation.section.embedded.begin.http');
  lacksScope(l, 4, '>', 'meta.embedded.block.json');
  hasScope(l, 5, 'client', 'meta.embedded.block.javascript');
  hasScope(l, 6, '%}', 'punctuation.section.embedded.end.http');
  hasScope(l, 7, '>>', 'keyword.operator.redirect.http');
  hasScope(l, 7, './out.json', 'string.unquoted.file-path.http');
});

test('unclosed pre-request script stops at ###', async () => {
  const l = await tokenize([
    '< {%',                       // 0
    '  request.variables.set("a", 1);', // 1
    '###',                        // 2
    'GET https://x/next',         // 3
  ].join('\n'));
  hasScope(l, 0, '{%', 'punctuation.section.embedded.begin.http');
  hasScope(l, 1, 'request', 'meta.script.http');
  hasScope(l, 2, '###', 'keyword.control.separator.http');
  lacksScope(l, 2, '###', 'meta.script.http');
  hasScope(l, 3, 'GET', 'keyword.other.method.http');
  lacksScope(l, 3, 'GET', 'meta.script.http');
});

test('unclosed pre-request script stops at ### even with open JS constructs', needsEmbedded, async () => {
  for (const body of ['  if (x) {', '  const s = `abc', '  /* open comment']) {
    const l = await tokenize(['< {%', body, '###', 'GET https://x/next'].join('\n'));
    hasScope(l, 2, '###', 'keyword.control.separator.http');
    lacksScope(l, 2, '###', 'meta.script.http');
    hasScope(l, 3, 'GET', 'keyword.other.method.http');
    lacksScope(l, 3, 'GET', 'meta.script.http');
  }

  // Code on the same line as {%
  const l = await tokenize(['< {% if (x) {', '  y();', '###', 'GET https://x/next'].join('\n'));
  hasScope(l, 0, 'if', 'keyword.control.conditional.js');
  hasScope(l, 2, '###', 'keyword.control.separator.http');
  lacksScope(l, 3, 'GET', 'meta.script.http');
});

test('the first %} ends the script, even inside a JS string or comment', needsEmbedded, async () => {
  const cases = ['const s = "%}', "const s = '%}", 'const s = `%}', 'foo(); // see %}', '/* %}', 'const r = /%}'];

  for (const code of cases) {
    // On a later line, and on the {% line itself
    for (const lines of [['< {%', `  ${code}`], [`< {% ${code}`]]) {
      const close = lines.length - 1;
      const l = await tokenize([...lines, '  if (x) {', 'GET https://x/next'].join('\n'));
      const percent = l[close].find((t) => t.text.includes('%}'));
      assert.deepEqual(percent, { text: '%}', scopes: ['source.http', 'meta.script.http', 'punctuation.section.embedded.end.http'] });
      lacksScope(l, close + 1, 'if', 'meta.script.http');
      hasScope(l, close + 2, 'GET', 'keyword.other.method.http');
      lacksScope(l, close + 2, 'GET', 'meta.script.http');
    }
  }

  // The JS before the %} is still highlighted, and an open string stops at the %}
  const l = await tokenize(['< {%', '  const s = "%}";', 'GET https://x/next'].join('\n'));
  hasScope(l, 1, 'const', 'storage.type.js');
  hasScope(l, 1, '"', 'string.quoted.double.js');
  hasScope(l, 1, '"', 'meta.embedded.block.javascript');
  lacksScope(l, 1, '%}', 'string.quoted.double.js');
  lacksScope(l, 1, '";', 'meta.script.http');
  hasScope(l, 2, 'GET', 'keyword.other.method.http');

  // Nothing before the %}: the script is empty
  for (const text of ['< {%%}', '< {%\n%}']) {
    const e = await tokenize(text + '\nGET https://x/next');
    hasScope(e, e.length - 2, '%}', 'punctuation.section.embedded.end.http');
    lacksScope(e, e.length - 1, 'GET', 'meta.script.http');
  }
});

test('closed scripts: one-liner, and code before %} on the last line', needsEmbedded, async () => {
  const l = await tokenize([
    'GET https://x',                          // 0
    '',                                       // 1
    '> {% client.log("one"); %}',             // 2
    '> {%',                                   // 3
    '  if (ok) {',                            // 4
    '    client.log("two");',                 // 5
    '  } %}',                                 // 6
    '>> ./out.json',                          // 7
  ].join('\n'));
  hasScope(l, 2, 'client', 'meta.embedded.block.javascript');
  hasScope(l, 2, '%}', 'punctuation.section.embedded.end.http');
  hasScope(l, 4, 'if', 'keyword.control.conditional.js');
  hasScope(l, 5, 'client', 'meta.embedded.block.javascript');
  hasScope(l, 6, '}', 'meta.embedded.block.javascript');
  hasScope(l, 6, '%}', 'punctuation.section.embedded.end.http');
  hasScope(l, 7, '>>', 'keyword.operator.redirect.http');
  lacksScope(l, 7, '>>', 'meta.script.http');
});

test('XML body vs. file reference', needsEmbedded, async () => {
  const l = await tokenize([
    'POST https://x',
    '',
    '<?xml version="1.0"?>',
    '<root id="{{id}}"/>',
    '###',
    'POST https://x',
    '',
    '<@latin1 ./{{dir}}/body.xml',
  ].join('\n'));
  hasScope(l, 2, '<', 'meta.embedded.block.xml');
  hasScope(l, 3, 'id', 'meta.embedded.block.xml');
  hasScope(l, 3, '{{', 'punctuation.definition.template-expression.begin.http');
  hasScope(l, 7, '<', 'keyword.operator.file-reference.http');
  hasScope(l, 7, 'latin1', 'constant.language.encoding.http');
  hasScope(l, 7, 'dir', 'variable.other.readwrite.http');
});

test('form-urlencoded and multipart bodies', async () => {
  const l = await tokenize([
    'POST https://x',                      // 0
    '',                                    // 1
    'user=ada&pass={{pw}}',                // 2
    '&token=abc==',                        // 3
    '###',                                 // 4
    'POST https://x',                      // 5
    '',                                    // 6
    '--Boundary',                          // 7
    'Content-Disposition: form-data; name="f"', // 8
    '',                                    // 9
    '< ./data.json',                       // 10
    '--Boundary--',                        // 11
  ].join('\n'));
  hasScope(l, 2, 'user', 'entity.other.attribute-name.form.http');
  hasScope(l, 2, 'pass', 'entity.other.attribute-name.form.http');
  hasScope(l, 2, 'pw', 'variable.other.readwrite.http');
  hasScope(l, 3, 'token', 'entity.other.attribute-name.form.http');
  lacksScope(l, 3, 'abc', 'entity.other.attribute-name.form.http');
  hasScope(l, 7, '--Boundary', 'keyword.other.boundary.multipart.http');
  hasScope(l, 8, 'Content-Disposition', 'support.type.property-name.header.http');
  hasScope(l, 10, '<', 'keyword.operator.file-reference.http');
  hasScope(l, 11, '--Boundary--', 'keyword.other.boundary.multipart.http');
});

test('GraphQL body stays a block even without a GraphQL grammar installed', async () => {
  const l = await tokenize([
    'POST https://x/graphql',
    '',
    'query User($id: ID!) {',
    '  user(id: "{{userId}}") { name }',
    '}',
  ].join('\n'));
  hasScope(l, 2, 'query', 'meta.embedded.block.graphql');
  hasScope(l, 3, 'userId', 'variable.other.readwrite.http');
  hasScope(l, 4, '}', 'meta.embedded.block.graphql');
});

test('GraphQL variables after a blank line are not GraphQL', async () => {
  const l = await tokenize([
    'POST https://x/graphql',              // 0
    '',                                    // 1
    'query User($id: ID!) {',              // 2
    '  user(id: $id) { name }',            // 3
    '}',                                   // 4
    '',                                    // 5
    '{',                                   // 6
    '  "id": "{{userId}}"',                // 7
    '}',                                   // 8
    '###',                                 // 9
    'GET https://x',                       // 10
  ].join('\n'));
  hasScope(l, 4, '}', 'meta.embedded.block.graphql');
  lacksScope(l, 6, '{', 'meta.embedded.block.graphql');
  lacksScope(l, 7, 'id', 'meta.embedded.block.graphql');
  hasScope(l, 7, 'userId', 'variable.other.readwrite.http');
  lacksScope(l, 8, '}', 'meta.embedded.block.graphql');
  hasScope(l, 9, '###', 'keyword.control.separator.http');
  hasScope(l, 10, 'GET', 'keyword.other.method.http');
});

test('GraphQL variables after a blank line are JSON', needsEmbedded, async () => {
  const l = await tokenize([
    'POST https://x/graphql',
    '',
    'query { me { name } }',
    '',
    '{ "id": 1 }',
  ].join('\n'));
  hasScope(l, 4, '{', 'meta.embedded.block.json');
  hasScope(l, 4, 'id', 'support.type.property-name.json');
  lacksScope(l, 4, 'id', 'meta.embedded.block.graphql');
});

test('body text is not mistaken for headers or requests', async () => {
  const l = await tokenize([
    'POST https://x',
    '',
    'GET is not a request here: really',
  ].join('\n'));
  lacksScope(l, 2, 'GET', 'keyword.other.method.http');
  lacksScope(l, 2, 'GET', 'support.type.property-name.header.http');
});

test('sample file tokenizes without errors', async () => {
  const text = fs.readFileSync(path.join(root, 'examples', 'sample.http'), 'utf8').replace(/\r\n/g, '\n');
  const lines = await tokenize(text);
  assert.ok(lines.length > 50);
});
