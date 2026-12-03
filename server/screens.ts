export const emptySessionStart = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 800px; height: 480px; overflow: hidden; background: #fff; color: #000; font-family: "DejaVu Sans"; }
body { padding: 48px 40px; }
h1 { font-size: 39px; line-height: 1.15; }
p { font-size: 24px; line-height: 1.3; margin-top: 24px; }
p + p { margin-top: 12px; }
</style>
</head>
<body>
<h1>No plan yet</h1>
<p>Pick a recipe on the server:</p>
<p><b>npm run plan</b> lists the recipes</p>
<p><b>npm run plan -- &lt;recipe id&gt;</b> plans one</p>
</body>
</html>
`;
