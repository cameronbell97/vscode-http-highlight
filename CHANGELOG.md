# Changelog

## 0.2.1 - 2026-12-01

- Updating documentation and metadata.

## 0.2.0 - 2026-12-01

First Marketplace release.

- Syntax highlighting for `.http` and `.rest` files: request lines (any method, any case, including `QUERY`), multi-line query strings, headers, `###` separators and titles, comments and `# @` directives, file variables and `{{variables}}`.
- Request bodies highlighted as JSON, XML, GraphQL, multipart or form-urlencoded, picked from the first body line. GraphQL variables after a blank line are highlighted as JSON.
- File includes, output redirects, response references and JetBrains pre-request and response handler scripts. Scripts are highlighted as JavaScript.
- A body or script always ends at the next `###` line, even if it's left unclosed.
- Highlighting for ```` ```http ```` and ```` ```rest ```` code blocks in Markdown.

## 0.1.0

First working POC.
