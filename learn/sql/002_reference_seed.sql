-- =============================================================================
-- 参考数据种子（可重复执行）
-- 1. learn_scene_dict：页面场景字典（主页 / 列表页 / 详情页为主分类，弹窗等为叠加状态）
-- 2. learn_sites：sites/sites.config.json 的 11 个条目（12 个域名，域名作为 site_id）
-- 业务功能分类（购物 / 预约 / ...）不另建字典表：查询时从当前链路范围内的
-- learn_chain_logs.function_code 去重生成；迁移会补齐旧库出现但配置表没有的站点。
-- =============================================================================
PRAGMA foreign_keys = ON;

BEGIN IMMEDIATE;

INSERT OR IGNORE INTO learn_scene_dict(scene_id, name, detect_hint, sort_order) VALUES
  ('home',    '主页',   '首页推荐、入口导航、搜索入口',       10),
  ('list',    '列表页', '多条结果/商品卡片、筛选排序、分页',  20),
  ('detail',  '详情页', '单个商品/店铺详情、价格、加购或预订', 30),
  ('popup',   '弹窗',   '遮罩层、权限弹窗、优惠券弹窗',       40),
  ('loading', '加载态', '骨架屏、加载指示、占位动画',         50),
  ('other',   '其他',   '',                                   90);

INSERT OR IGNORE INTO learn_sites(site_id, name, domain, category, locale, status) VALUES
  ('www.yodobashi.com',         'Yodobashi',       'www.yodobashi.com',         'shopping',               'ja-JP', '学习中'),
  ('store.dsc.starbucks.co.jp', '星巴克日本商城',   'store.dsc.starbucks.co.jp', 'shopping',               'ja-JP', '学习中'),
  ('www.rakuten.co.jp',         '乐天市场',         'www.rakuten.co.jp',         'shopping',               'ja-JP', '学习中'),
  ('search.rakuten.co.jp',      '乐天市场（搜索）', 'search.rakuten.co.jp',      'shopping',               'ja-JP', '学习中'),
  ('shopping.yahoo.co.jp',      'Yahoo!购物',       'shopping.yahoo.co.jp',      'shopping',               'ja-JP', '学习中'),
  ('www.hotpepper.jp',          'Hot Pepper 餐厅',  'www.hotpepper.jp',          'reservation-restaurant', 'ja-JP', '学习中'),
  ('beauty.hotpepper.jp',       'Hot Pepper 美容',  'beauty.hotpepper.jp',       'reservation-beauty',     'ja-JP', '学习中'),
  ('www.gnavi.co.jp',           '楽天Gurunavi',     'www.gnavi.co.jp',           'reservation-restaurant', 'ja-JP', '学习中'),
  ('www.jalan.net',             'Jalan じゃらん',   'www.jalan.net',             'reservation-hotel',      'ja-JP', '学习中'),
  ('travel.rakuten.co.jp',      '楽天旅游',         'travel.rakuten.co.jp',      'reservation-hotel',      'ja-JP', '学习中'),
  ('tablecheck.com',            'TableCheck',       'tablecheck.com',            'reservation-restaurant', 'ja-JP', '学习中'),
  ('rurubu.travel',             'Rurubu',           'rurubu.travel',             'reservation-hotel',      'ja-JP', '学习中');

COMMIT;
