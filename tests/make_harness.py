"""Build tests/_harness.html: the real index.html with demo data and a fake GPS
injected, plus tests/drive.js run after the app to open a given view.
Usage: python3 tests/make_harness.py, then open
http://localhost:8765/tests/_harness.html?view=list|detail|finder|walk|draw|menu|edit|probe"""
import pathlib, re
root = pathlib.Path(__file__).resolve().parent.parent
html = (root / "index.html").read_text()
inject = '<base href="../">\n<script src="tests/stub.js"></script>\n'
html = html.replace("<head>", "<head>\n" + inject, 1)
html = html.replace('<script type="module" src="js/app.js"></script>',
                    '<script type="module" src="js/app.js"></script>\n  <script type="module" src="tests/drive.js"></script>')
(root / "tests" / "_harness.html").write_text(html)
print("wrote tests/_harness.html")
