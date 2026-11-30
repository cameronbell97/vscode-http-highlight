const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const root = path.join(__dirname, '..');

// The embedded body grammars (JSON, XML, JS) ship with VS Code, not with this
// extension. The tests load copies of them from the tm-grammars package.
// GraphQL is left out on purpose: a GraphQL body must still work without it.
// Markdown is the host grammar for the ```http code block injection.
const grammarFiles = {
  'source.http': path.join(root, 'syntaxes', 'http.tmLanguage.json'),
  'markdown.http.codeblock': path.join(root, 'syntaxes', 'http.markdown.tmLanguage.json'),
  'text.html.markdown': require.resolve('tm-grammars/grammars/markdown.json'),
  'source.json': require.resolve('tm-grammars/grammars/json.json'),
  'text.xml': require.resolve('tm-grammars/grammars/xml.json'),
  'source.js': require.resolve('tm-grammars/grammars/javascript.json'),
};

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
    // Mirrors "injectTo" in package.json.
    getInjections: (scopeName) => (scopeName === 'text.html.markdown' ? ['markdown.http.codeblock'] : undefined),
  });

  return {
    http: await registry.loadGrammar('source.http'),
    markdown: await registry.loadGrammar('text.html.markdown'),
  };
}

const grammarsPromise = loadGrammar();

async function tokenize(text, language = 'http') {
  const grammar = (await grammarsPromise)[language];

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
    'unclosed {{ in a header name': 'GET https://x\n' + '{{a'.repeat(7000) + ': v',
    'variables in a header name with no colon': 'GET https://x\n' + 'a{{b}}'.repeat(5000),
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

test('variables in header names', async () => {
  const l = await tokenize([
    'GET https://x',                       // 0
    '{{hdr}}: v',                          // 1
    'X-{{prefix}}-Id: {{id}}',             // 2
    '{{a}}{{b}}:v',                        // 3
    '###',                                 // 4
    'POST https://x',                      // 5
    '',                                    // 6
    '--B',                                 // 7
    '{{hdr}}: v',                          // 8
  ].join('\n'));
  hasScope(l, 1, '{{', 'support.type.property-name.header.http');
  hasScope(l, 1, '{{', 'punctuation.definition.template-expression.begin.http');
  hasScope(l, 1, 'hdr', 'variable.other.readwrite.http');
  hasScope(l, 1, 'hdr', 'support.type.property-name.header.http');
  hasScope(l, 1, ':', 'punctuation.separator.key-value.http');
  hasScope(l, 1, 'v', 'string.unquoted.header-value.http');
  hasScope(l, 2, 'X-', 'support.type.property-name.header.http');
  hasScope(l, 2, 'prefix', 'variable.other.readwrite.http');
  hasScope(l, 2, '-Id', 'support.type.property-name.header.http');
  hasScope(l, 2, 'id', 'string.unquoted.header-value.http');
  hasScope(l, 3, 'a', 'variable.other.readwrite.http');
  hasScope(l, 3, 'b', 'support.type.property-name.header.http');
  hasScope(l, 3, 'v', 'string.unquoted.header-value.http');
  hasScope(l, 8, 'hdr', 'support.type.property-name.header.http');

  // An unclosed {{, or a name starting with a non-word character, is not a header name
  const n = await tokenize(['GET https://x', '{{a: v', '-{{a}}: v'].join('\n'));
  lacksScope(n, 1, '{{a', 'support.type.property-name.header.http');
  lacksScope(n, 2, 'a', 'support.type.property-name.header.http');
});

test('system variables with arguments', async () => {
  const l = await tokenize('GET https://x/{{$randomInt 1 10}}/{{login.response.body.$.id}}');
  hasScope(l, 0, '$randomInt', 'variable.language.system.http');
  hasScope(l, 0, '1', 'constant.numeric.http');
  hasScope(l, 0, 'login', 'variable.other.readwrite.http');
  lacksScope(l, 0, 'id', 'variable.language.system.http');
});

test('JSON body is embedded, keeps variables, and stops at ###', async () => {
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

test('response handler script and redirect after a body', async () => {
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

test('unclosed pre-request script stops at ### even with open JS constructs', async () => {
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

test('the first %} ends the script, even inside a JS string or comment', async () => {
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

test('closed scripts: one-liner, and code before %} on the last line', async () => {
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

test('XML body vs. file reference', async () => {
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

test('GraphQL variables after a blank line are JSON', async () => {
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

test('```http and ```rest code blocks in Markdown', async () => {
  const l = await tokenize([
    '# Title',                             // 0
    '',                                    // 1
    '```http',                             // 2
    'POST https://x/{{id}}',               // 3
    'Content-Type: application/json',      // 4
    '',                                    // 5
    '{ "a": 1',                            // 6
    '```',                                 // 7
    '',                                    // 8
    'GET https://x after the block',       // 9
    '',                                    // 10
    '~~~ REST title="x"',                  // 11
    '> {%',                                // 12
    '  client.log(1);',                    // 13
    '~~~',                                 // 14
    'text',                                // 15
  ].join('\n'), 'markdown');
  hasScope(l, 2, 'http', 'fenced_code.block.language.markdown');
  hasScope(l, 3, 'POST', 'keyword.other.method.http');
  hasScope(l, 3, 'POST', 'meta.embedded.block.http');
  hasScope(l, 3, 'id', 'variable.other.readwrite.http');
  hasScope(l, 4, 'Content-Type', 'support.type.property-name.header.http');
  hasScope(l, 6, 'a', 'support.type.property-name.json');
  // The closing fence ends the block, even inside an unclosed JSON body ...
  hasScope(l, 7, '```', 'punctuation.definition.markdown');
  lacksScope(l, 7, '```', 'meta.embedded.block.http');
  lacksScope(l, 9, 'GET', 'keyword.other.method.http');
  hasScope(l, 11, 'REST', 'fenced_code.block.language.markdown');
  hasScope(l, 12, '{%', 'punctuation.section.embedded.begin.http');
  hasScope(l, 13, 'client', 'meta.embedded.block.javascript');
  // ... or an unclosed script
  lacksScope(l, 14, '~~~', 'meta.script.http');
  lacksScope(l, 15, 'text', 'meta.embedded.block.http');
});

test('other Markdown code blocks are not HTTP', async () => {
  const l = await tokenize(['```httpx', 'GET https://x', '```', '```', 'GET https://x', '```'].join('\n'), 'markdown');
  lacksScope(l, 1, 'GET', 'keyword.other.method.http');
  lacksScope(l, 4, 'GET', 'keyword.other.method.http');
});

// Renders tokens like vscode-tmgrammar-snap: each source line after a `>`,
// then one `^^^ scopes` line per token under the characters it covers.
// Whitespace-only tokens and the root `source.http` scope are left out.
function renderTokens(source, lines) {
  const out = [];

  source.split('\n').forEach((line, i) => {
    out.push('>' + line);

    // Tokens cover the line in order, so a running offset gives each one's column.
    let start = 0;

    for (const t of lines[i]) {
      if (t.text.trim() !== '')
        out.push(' '.repeat(start + 1) + '^'.repeat(t.text.length) + ' ' + t.scopes.slice(1).join(' '));

      start += t.text.length;
    }
  });

  return out.join('\n');
}

// Any change to how the sample file is highlighted fails this test.
// After an intended change, update test/grammar.test.js.snapshot with:
//   npm run test:update-snapshots
test('sample file snapshot', async (t) => {
  const text = fs.readFileSync(path.join(root, 'examples', 'sample.http'), 'utf8').replace(/\r\n/g, '\n');
  const lines = await tokenize(text);
  t.assert.snapshot(renderTokens(text, lines), { serializers: [(s) => s] });
});
