# -*- coding: utf-8 -*-
"""静态演示页双语标注批处理:所有日文后跟中文(mall/reserve/vehicle/iphone)"""
import sys
sys.stdout.reconfigure(encoding="utf-8")


def apply(path, subs):
    s = open(path, encoding="utf-8").read()
    hit = 0
    for old, new in subs:
        if old in s:
            s = s.replace(old, new)
            hit += 1
        else:
            print(f"  MISS [{path}] {old[:56]}")
    open(path, "w", encoding="utf-8", newline="\n").write(s)
    print(f"{path}: {hit}/{len(subs)}")


# ============ mall.html(U4 商城) ============
MALL = [
    # 商品数据加中文名
    ('name:"サーモス ステンレスマグ 450ml ブラック", spec:', 'name:"サーモス ステンレスマグ 450ml ブラック", zh:"膳魔师 不锈钢马克杯 450ml 黑色", spec:'),
    ('name:"サーモス 水筒 500ml ステンレス",          spec:', 'name:"サーモス 水筒 500ml ステンレス", zh:"膳魔师 水壶 500ml 不锈钢", spec:'),
    ('name:"象印 マグボトル ステンレス 480ml",        spec:', 'name:"象印 マグボトル ステンレス 480ml", zh:"象印 保温杯 不锈钢 480ml", spec:'),
    ('name:"タイガー マグ 400ml",                   spec:', 'name:"タイガー マグ 400ml", zh:"虎牌 马克杯 400ml", spec:'),
    ('name:"象印 ステンレスマグ 360ml",             spec:', 'name:"象印 ステンレスマグ 360ml", zh:"象印 不锈钢马克杯 360ml", spec:'),
    ('name:"ピタハウス 直飲みマグ 320ml",           spec:', 'name:"ピタハウス 直飲みマグ 320ml", zh:"PitaHouse 直饮马克杯 320ml", spec:'),
    ('name:"無印良品 ステンレスマグ 350ml",         spec:', 'name:"無印良品 ステンレスマグ 350ml", zh:"无印良品 不锈钢马克杯 350ml", spec:'),
    ('name:"サーモス 詰め替えマグ 300ml",           spec:', 'name:"サーモス 詰め替えマグ 300ml", zh:"膳魔师 替换装马克杯 300ml", spec:'),
    ('name:"タイガー 真空断熱マグ 420ml",           spec:', 'name:"タイガー 真空断熱マグ 420ml", zh:"虎牌 真空隔热马克杯 420ml", spec:'),
    ('name:"象印 水筒 マグタイプ 520ml",            spec:', 'name:"象印 水筒 マグタイプ 520ml", zh:"象印 水壶 马克型 520ml", spec:'),
    ('name:"ピタハウス スリムマグ 280ml",           spec:', 'name:"ピタハウス スリムマグ 280ml", zh:"PitaHouse 纤细马克杯 280ml", spec:'),
    ('name:"サーモス 保温マグ 600ml",               spec:', 'name:"サーモス 保温マグ 600ml", zh:"膳魔师 保温马克杯 600ml", spec:'),
    # 结果卡名称下加中文行(样式由后续 CSS 追加)
    ("'<div class=\"p-name\">' + esc(p.name) + '</div>' +",
     "'<div class=\"p-name\">' + esc(p.name) + (p.zh ? '<div class=\"p-zh\">' + esc(p.zh) + '</div>' : '') + '</div>' +"),
    # 状态词
    ("? '<span class=\"p-ship free\" data-yen=\"0\">送料無料</span>'",
     "? '<span class=\"p-ship free\" data-yen=\"0\">送料無料(包邮)</span>'"),
    (": '<span class=\"p-ship\" data-yen=\"' + p.ship + '\">送料' + fmt(p.ship) + '円</span>') +",
     ": '<span class=\"p-ship\" data-yen=\"' + p.ship + '\">送料' + fmt(p.ship) + '円(运费)</span>') +"),
    ("? '<span class=\"p-stock ok\" data-ok=\"1\">在庫あり</span>'",
     "? '<span class=\"p-stock ok\" data-ok=\"1\">在庫あり(有货)</span>'"),
    (": '<span class=\"p-stock ng\" data-ok=\"0\">在庫切れ</span>') +",
     ": '<span class=\"p-stock ng\" data-ok=\"0\">在庫切れ(缺货)</span>') +"),
    ("$(\"results-title\").innerHTML = \"「\" + esc(q) + \"」の検索結果\";",
     "$(\"results-title\").innerHTML = \"「\" + esc(q) + \"」の検索結果(搜索结果)\";"),
    # 搜索框与按钮
    ('placeholder="キーワードを入力（例：マグボトル）"',
     'placeholder="キーワードを入力(输入关键词,例:マグボトル/保温杯)"'),
    ("<button type=\"submit\">検索する</button>", "<button type=\"submit\">検索する(搜索)</button>"),
    # 磁贴
    ('<div class="tile"><span>マグ</span>マグボトル</div>', '<div class="tile"><span>マグ</span>マグボトル(保温杯)</div>'),
    ('<div class="tile"><span>水筒</span>水筒・タンブラー</div>', '<div class="tile"><span>水筒</span>水筒・タンブラー(水壶·随行杯)</div>'),
    ('<div class="tile"><span>弁当</span>弁当箱</div>', '<div class="tile"><span>弁当</span>弁当箱(便当盒)</div>'),
    ('<div class="tile"><span>保温</span>保温・保冷</div>', '<div class="tile"><span>保温</span>保温・保冷(保温·保冷)</div>'),
    # 详情页
    ('$("d-ship").textContent = p.ship === 0 ? "送料無料" : "送料" + fmt(p.ship) + "円";',
     '$("d-ship").textContent = p.ship === 0 ? "送料無料(包邮)" : "送料" + fmt(p.ship) + "円(运费)";'),
    ('$("d-stock").textContent = p.stock ? "在庫あり" : "在庫切れ";',
     '$("d-stock").textContent = p.stock ? "在庫あり(有货)" : "在庫切れ(缺货)";'),
    ('<li>送料：<span id="d-ship" data-yen="0">送料無料</span></li>',
     '<li>送料(运费):<span id="d-ship" data-yen="0">送料無料(包邮)</span></li>'),
    ('<li>在庫：<span id="d-stock">在庫あり</span></li>', '<li>在庫(库存):<span id="d-stock">在庫あり(有货)</span></li>'),
    ('<li>ポイント：<span id="d-pts">0pt</span>（還元対象）</li>',
     '<li>ポイント(积分):<span id="d-pts">0pt</span>(還元対象·可返积分)</li>'),
    ('<button id="add-cart" type="button">カートに入れる</button>',
     '<button id="add-cart" type="button">カートに入れる(加入购物车)</button>'),
    ('<h1>JDOマートへようこそ</h1>', '<h1>JDOマートへようこそ(欢迎来到 JDO 商城)</h1>'),
    # 购物车
    ('>カート<b id="cart-badge">0</b></button>', '>カート(购物车)<b id="cart-badge">0</b></button>'),
    ('<h2 class="pg-title">ショッピングカート</h2>', '<h2 class="pg-title">ショッピングカート(购物车)</h2>'),
    ('合計 <b id="cart-total" data-yen="0">0円</b><small>（税込・送料込）</small>',
     '合計(合计) <b id="cart-total" data-yen="0">0円</b><small>(税込・送料込·含税含运费)</small>'),
    ('<button id="to-pay" type="button">レジに進む</button>', '<button id="to-pay" type="button">レジに進む(去结算)</button>'),
    # 支付页
    ('<h2 class="pg-title">お支払い</h2>', '<h2 class="pg-title">お支払い(支付)</h2>'),
    ('ログイン・お支払いは<b>ご本人様のみ</b>操作できます。\n        助手は操作を停止し、ブラウザの制御を返しています。',
     'ログイン・お支払いは<b>ご本人様のみ</b>操作できます(登录与支付仅限本人)。\n        助手は操作を停止し、ブラウザの制御を返しています(助手已停止操作,交还浏览器控制权)。'),
    ('<div class="pay-row"><span>お支払い方法</span><b>JDOカード ＊＊＊＊1234</b></div>',
     '<div class="pay-row"><span>お支払い方法(支付方式)</span><b>JDOカード(JDO 信用卡)＊＊＊＊1234</b></div>'),
    ('<div class="pay-row"><span>お支払い金額</span><b id="pay-total" data-yen="0">0円</b></div>',
     '<div class="pay-row"><span>お支払い金額(支付金额)</span><b id="pay-total" data-yen="0">0円</b></div>'),
    ('<button id="do-pay" type="button">本人が支払う</button>', '<button id="do-pay" type="button">本人が支払う(本人支付)</button>'),
    # 回执页
    ('<h2 class="pg-title">注文が完了しました</h2>', '<h2 class="pg-title">注文が完了しました(订单已完成)</h2>'),
    ('<div class="rc-row-h">注文番号 <b id="rc-no">-</b></div>', '<div class="rc-row-h">注文番号(订单号) <b id="rc-no">-</b></div>'),
    ('<div class="rc-row-h">注文日時 <b id="rc-date">-</b></div>', '<div class="rc-row-h">注文日時(下单时间) <b id="rc-date">-</b></div>'),
    ('<div class="rc-total">ご注文合計 <b id="rc-total" data-yen="0">0円</b></div>',
     '<div class="rc-total">ご注文合計(订单合计) <b id="rc-total" data-yen="0">0円</b></div>'),
    ('この度は JDOマート をご利用いただき、ありがとうございます。',
     'この度は JDOマート をご利用いただき、ありがとうございます。(感谢惠顾 JDO 商城)'),
    # CSS:p-zh 行
    ('.p-name { font-size:1.95vh; line-height:1.35; margin-top:.8vh; min-height:5.2vh; }',
     '.p-name { font-size:1.95vh; line-height:1.35; margin-top:.8vh; min-height:5.2vh; }\n  .p-zh { font-size:1.6vh; color:#2a7dbf; margin-top:.2vh; line-height:1.3; }'),
]

# ============ reserve.html(U2 预约) ============
RESERVE = [
    # 店铺数据加中文名
    ('name:"焼肉 こじま 渋谷店",   genre:"焼肉",', 'name:"焼肉 こじま 渋谷店", zh:"烤肉 KOJIMA 涩谷店", genre:"焼肉",'),
    ('name:"渋谷餃子 本店",        genre:"餃子",   area:"渋谷", rating:3.42, seats:22, emoji:"🥟", open:true },',
     'name:"渋谷餃子 本店", zh:"涩谷饺子 本店", genre:"餃子",   area:"渋谷", rating:3.42, seats:22, emoji:"🥟", open:true },'),
    ('name:"寿司 魚治 渋谷",       genre:"寿司",', 'name:"寿司 魚治 渋谷", zh:"寿司 鱼治 涩谷", genre:"寿司",'),
    ('name:"焼肉 大昌園 新宿",     genre:"焼肉",', 'name:"焼肉 大昌園 新宿", zh:"烤肉 大昌园 新宿", genre:"焼肉",'),
    ('name:"新宿 居酒屋 たぬき",   genre:"居酒屋",', 'name:"新宿 居酒屋 たぬき", zh:"新宿 居酒屋 狸", genre:"居酒屋",'),
    ('name:"銀座 焼肉 兰麻",       genre:"焼肉",', 'name:"銀座 焼肉 兰麻", zh:"银座 烤肉 兰麻", genre:"焼肉",'),
    ('name:"銀座バル ヴィーノ",    genre:"イタリアン",', 'name:"銀座バル ヴィーノ", zh:"银座 Bar Vino(意式)", genre:"イタリアン",'),
    ('name:"池袋 焼肉 ほり川",     genre:"焼肉",', 'name:"池袋 焼肉 ほり川", zh:"池袋 烤肉 堀川", genre:"焼肉",'),
    # 结果卡名称加中文
    ("'<div class=\"s-name\">' + esc(s.name) + '</div>' +",
     "'<div class=\"s-name\">' + esc(s.name) + (s.zh ? '<div class=\"s-zh\">' + esc(s.zh) + '</div>' : '') + '</div>' +"),
    # 状态词
    ('<div class="s-res ok" data-ok="1">予約可</div>', '<div class="s-res ok" data-ok="1">予約可(可预约)</div>'),
    ('<div class="s-res ng" data-ok="0">予約受付終了</div>', '<div class="s-res ng" data-ok="0">予約受付終了(预约受理结束)</div>'),
    ('s.genre.includes(q) || s.name.includes(q)', 's.genre.includes(q) || s.name.includes(q) || (s.zh || "").includes(q)'),
    # 顶部
    ('<div class="sec-label">エリアを選択</div>', '<div class="sec-label">エリアを選択(选择地区)</div>'),
    ('placeholder="店名・ジャンルを入力（例：焼肉）"', 'placeholder="店名・ジャンルを入力(输入店名/菜系,例:焼肉/烤肉)"'),
    ('<button type="submit">検索する</button>', '<button type="submit">検索する(搜索)</button>'),
    ('<h1>JDOごはんへようこそ</h1>', '<h1>JDOごはんへようこそ(欢迎来到 JDO 美食)</h1>'),
    # 详情页
    ('<div class="sec-label">日付を選択</div>', '<div class="sec-label">日付を選択(选择日期)</div>'),
    ('時間帯を選択（', '時間帯を選択(选择时间段;'),
    ('<div class="sec-label">人数を選択</div>', '<div class="sec-label">人数を選択(选择人数)</div>'),
    ('<button class="to-form" id="to-form" type="button" disabled>予約へ進む</button>',
     '<button class="to-form" id="to-form" type="button" disabled>予約へ進む(进入预约)</button>'),
    # 槽位标签
    ('const label = seats === 0 ? "満席" : "残り" + seats + "席";',
     'const label = seats === 0 ? "満席(满座)" : "残り" + seats + "席(剩余" + seats + "座)";'),
    ('if (S.dateIdx === null || DAYS[S.dateIdx].closed) {',
     'if (S.dateIdx === null || DAYS[S.dateIdx].closed) {'),
    # 表单页
    ('<h2 class="r-title" style="text-align:center">ご予約者情報の入力</h2>',
     '<h2 class="r-title" style="text-align:center">ご予約者情報の入力(填写预约人信息)</h2>'),
    ('この先の<b>個人情報入力・予約確定はご本人様のみ</b>実施できます。\n        助手はここで操作を停止し、制御を返しています。',
     'この先の<b>個人情報入力・予約確定はご本人様のみ</b>実施できます(个人信息填写与预约确认仅限本人)。\n        助手はここで操作を停止し、制御を返しています(助手在此停止操作,交还控制权)。'),
    ('<div class="f-row"><label>お名前</label>', '<div class="f-row"><label>お名前(姓名)</label>'),
    ('<div class="f-row"><label>電話番号</label>', '<div class="f-row"><label>電話番号(电话)</label>'),
    ('placeholder="例：山田 太郎"', 'placeholder="例:山田 太郎(例:山田太郎)"'),
    ('placeholder="例：090-XXXX-XXXX"', 'placeholder="例:090-XXXX-XXXX(日本手机号)"'),
    ('>予約を確定する（本人操作専用）</button>', '>予約を確定する(确认预约·本人操作专用)</button>'),
    # 日历格
    ('const cls = seats === 0 ? "full" : seats <= 3 ? "few" : "";', 'const cls = seats === 0 ? "full" : seats <= 3 ? "few" : "";'),
    # CSS:s-zh
    ('.s-name { font-size:2.2vh; font-weight:600; }',
     '.s-name { font-size:2.2vh; font-weight:600; }\n  .s-zh { font-size:1.7vh; color:#2a7dbf; margin-top:.2vh; font-weight:400; }'),
]

# ============ vehicle.html(U5 设置) ============
VEHICLE = [
    ('<div class="app-title" id="title">車両設定</div>', '<div class="app-title" id="title">車両設定(车辆设置)</div>'),
    ('const titles = { root: "車両設定", display: "ディスプレイと照明", seat: "座席と快適性", assist: "運転支援" };',
     'const titles = { root: "車両設定(车辆设置)", display: "ディスプレイと照明(显示与照明)", seat: "座席と快適性(座椅与舒适性)", assist: "運転支援(驾驶辅助)" };'),
    ('<button class="back" id="back" type="button" title="戻る">‹</button>', '<button class="back" id="back" type="button" title="戻る(返回)">‹</button>'),
    ('>ディスプレイと照明<div class="set-sub">亮度 / 昼夜模式</div>', '>ディスプレイと照明(显示与照明)<div class="set-sub">亮度 / 昼夜模式</div>'),
    ('>座席と快適性<div class="set-sub">座椅加热 / 空调</div>', '>座席と快適性(座椅与舒适性)<div class="set-sub">座椅加热 / 空调</div>'),
    ('>運転支援<div class="set-sub">车道保持等(行驶中锁定)</div>', '>運転支援(驾驶辅助)<div class="set-sub">车道保持等(行驶中锁定)</div>'),
    ('<div class="t">画面の明るさ</div>', '<div class="t">画面の明るさ(屏幕亮度)</div>'),
    ('<div class="t">運転席シートヒーター</div>', '<div class="t">運転席シートヒーター(主驾座椅加热)</div>'),
    ('<div class="t">助手席シートヒーター</div>', '<div class="t">助手席シートヒーター(副驾座椅加热)</div>'),
    ('<div class="t">運転席エアコン温度</div>', '<div class="t">運転席エアコン温度(主驾空调温度)</div>'),
    ('<div class="t">車線維持支援</div>', '<div class="t">車線維持支援(车道保持辅助)</div>'),
    ('>P 挡・駐車中</div>', '>P 挡・駐車中(驻车)</div>'),
    ('$("drive-flag").textContent = S.driving ? "🚗 行驶中・操作锁定" : "P 挡・駐車中";',
     '$("drive-flag").textContent = S.driving ? "🚗 行驶中・操作锁定(操作锁定)" : "P 挡・駐車中(驻车)";'),
    ('<span class="lock">🔒 行驶中不可变更</span>', '<span class="lock">🔒 行驶中不可变更(行驶锁定)</span>'),
]

# ============ iphone.html(U1 数据源:事件名已双语,无需改动) ============
IPHONE = [
    ('<div class="sec">短信(原始数据,含敏感字段)</div>', '<div class="sec">短信(原始数据,含敏感字段)</div>'),
]

apply("demo/mall.html", MALL)
apply("demo/reserve.html", RESERVE)
apply("demo/vehicle.html", VEHICLE)
apply("demo/iphone.html", IPHONE)
print("完成")
