---
'myst-common': minor
'myst-cli': minor
---

Add preprocessors to plugins: a plugin's `preprocessors` change a page's source text before it is parsed, for substitutions or templating whose output is itself MyST. A preprocessor may return a source map, through which MyST traces the positions it reports back to the file as written.
