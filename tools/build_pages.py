"""Собирает index.html в корне репозитория для GitHub Pages: пути к файлам сайта ведут в папку site/."""
import re, sys
s = open("site/index.html", encoding="utf-8").read()
s = re.sub(r"""([="(`'])(img|video)/""", r"\1site/\2/", s)
s = re.sub(r'href="(favicon|apple-touch)', r'href="site/\1', s)
s = s.replace('src="products.js', 'src="site/products.js')
sys.stdout.write(s)
