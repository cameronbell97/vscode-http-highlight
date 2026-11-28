# HTTP syntax highlighting

A VS Code extension that highlights `.http` and `.rest` files, the request-file format used by REST Client, JetBrains HTTP Client and Visual Studio. It only adds a grammar. It does not send requests.

## What gets highlighted

- Request lines. Method, URL, query parameters and `HTTP/1.1`. A bare `https://...` line also counts as a request.
- Query strings split over several indented `?` / `&` lines.
- Headers, until the first blank line.
- `###` separators. Any text after `###` shows as the request title.
- `#` and `//` comments, plus directives such as `# @name login`, `# @prompt password` and `# @no-redirect`.
- File variables (`@host = example.com`).
- `{{variables}}` everywhere, including inside JSON and XML bodies. System variables like `{{$guid}}` and `{{$randomInt 1 10}}` get their own colour.
- Request bodies. The first non-blank body line picks the language:
  - `{` or `[` starts JSON
  - `<?xml` or `<tag` starts XML
  - `query`, `mutation`, `subscription` or `fragment` starts GraphQL (full colouring needs a GraphQL extension)
  - `--boundary` starts a multipart body
  - `key=value` starts a form-urlencoded body
- File includes (`< ./body.json`, `<@ ./body.json`, `<@latin1 ./body.json`).
- JetBrains response handlers (`> {% ... %}`, `> ./handler.js`), pre-request scripts (`< {% ... %}`), output redirects (`>> ./out.json`, `>>! ./out.json`) and response references (`<> ./previous.json`). Script blocks are highlighted as JavaScript.

A body always ends at the next `###` line, even if the JSON or XML above it is broken.

## Try it

Open this folder in VS Code and press `F5`. A new window opens with `examples/sample.http` loaded.

To install it for everyday use, package it and install the `.vsix`:

```sh
npx @vscode/vsce package --allow-missing-repository
code --install-extension vscode-http-highlight-0.1.0.vsix
```

## Tests

```sh
npm install
npm test
```

The tests run the grammar through `vscode-textmate`, the tokenizer VS Code uses, and check scopes on known inputs. The JSON, XML and JavaScript body tests need the built-in grammars from a local VS Code install. Set `VSCODE_EXTENSIONS_DIR` to point at a different `resources/app/extensions` folder. If no install is found, those tests are skipped.

## Known limits

- The extension registers the `http` language id. REST Client registers the same id, so if both are installed one grammar wins. You only need this extension when REST Client isn't installed.
- Requests must be separated by `###`. Without it, a second request line after a body is treated as body text.
- A GraphQL body that starts with `{` (shorthand query) is highlighted as JSON.
