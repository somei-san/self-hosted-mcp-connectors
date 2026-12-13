// OneNote が includeIDs=true で返すHTMLを模したもの
export const PAGE_HTML = `<html lang="ja-JP">
<head><title>週の予定</title></head>
<body data-absolute-enabled="true">
<div id="div:{aaa}{1}" data-id="_default" style="position:absolute">
<h1 id="h1:{aaa}{2}">週の予定</h1>
<p id="p:{aaa}{3}">準備&nbsp;5分</p>
<ul id="ul:{aaa}{4}">
<li id="li:{aaa}{5}">りんご 3個 × 120円</li>
<li id="li:{aaa}{6}">パン &amp; バター <span>(朝食用)</span></li>
</ul>
<table id="table:{aaa}{7}"><tr id="tr:{aaa}{8}"><td id="td:{aaa}{9}"><p id="p:{aaa}{10}">品目</p></td><td>数量</td></tr></table>
<div id="div:{aaa}{11}"><div id="div:{aaa}{12}"><p id="p:{aaa}{13}">メモ</p></div></div>
<br id="br:{aaa}{14}"/>
</div>
</body>
</html>`;
