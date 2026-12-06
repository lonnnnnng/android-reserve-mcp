import json
import sys
from html.parser import HTMLParser


class StockParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stocks = []
        self.active = None
        self.errors = []
        self.inert = []

    def handle_starttag(self, tag, attrs):
        # long: 原始文本容器内的伪标签没有页面节点语义，不能让无关结束标签提前恢复库存识别。
        if self.inert and self.inert[-1] != 'template':
            return
        if tag in ('script', 'style', 'template', 'noscript', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'):
            self.inert.append(tag)
        keys = [key for key, _ in attrs]
        if len(keys) != len(set(keys)):
            self.errors.append('duplicate-attribute')
        values = dict(attrs)
        if not self.inert and values.get('id') == 'stock':
            if tag != 'p' or self.active is not None:
                self.errors.append('stock-node-shape')
            self.active = {'attributes': values, 'text': ''}
            self.stocks.append(self.active)
        elif self.active is not None:
            self.errors.append('stock-nested-markup')

    def handle_endtag(self, tag):
        if self.inert:
            if tag == self.inert[-1]:
                self.inert.pop()
            return
        if tag == 'p':
            self.active = None

    def handle_data(self, data):
        if self.active is not None and not self.inert:
            self.active['text'] += data


values = json.load(open(sys.argv[1], encoding='utf-8'))
result = []
for value in values:
    parser = StockParser()
    parser.feed(value)
    parser.close()
    result.append({'stocks': parser.stocks, 'errors': parser.errors})
print(json.dumps(result, ensure_ascii=False))
