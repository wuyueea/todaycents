-- Isolated report fixtures shared by browser regression, visual QA and phasecheck.
INSERT INTO category (id,parent_id,name,kind,sort)
SELECT 'r6-child',id,'家庭用品','expense',90 FROM category
WHERE name='日用' AND parent_id IS NULL LIMIT 1;

UPDATE account SET created_at='2026-11-01T04:00:00Z',
  monthly_budget_cents=CASE name WHEN '银行卡' THEN 95000 WHEN '微信' THEN 30000 WHEN '支付宝' THEN 25000 END
WHERE archived_at IS NULL;
INSERT OR REPLACE INTO app_meta (key,value)
SELECT 'account-budget-months:'||id,
  '[["2026-11",'||COALESCE(CAST(monthly_budget_cents AS TEXT),'null')||']]'
FROM account WHERE archived_at IS NULL;

WITH sample(id,day,cents,direction,category,account,note,pair,deleted) AS (VALUES
  ('daily','2026-11-21',-3280,'expense','家庭用品','微信','洗衣液',NULL,NULL),
  ('income','2026-11-21',120000,'income','生活费','银行卡','生活费',NULL,NULL),
  ('out','2026-11-21',-20000,'transfer',NULL,'银行卡','转至支付宝','r6-pair',NULL),
  ('in','2026-11-21',20000,'transfer',NULL,'支付宝','转入支付宝','r6-pair',NULL),
  ('lunch','2026-11-21',-1650,'expense','饮食','支付宝','午餐',NULL,NULL),
  ('breakfast','2026-11-21',-600,'expense','饮食','微信','早餐',NULL,NULL),
  ('adjust','2026-11-18',50000,'adjust',NULL,'微信','对账样本',NULL,NULL),
  ('deleted','2026-11-18',-99999,'expense','日用','微信','已软删样本',NULL,'2026-11-18T06:00:00Z'),
  ('small-income','2026-11-18',8500,'income','报销','微信','拼单报销',NULL,NULL),
  ('supplies','2026-11-16',-11570,'expense','日用','银行卡','晚秋用品',NULL,NULL),
  ('cooking','2026-11-15',-9730,'expense','饮食','微信','本周买菜',NULL,NULL),
  ('travel','2026-11-14',-10200,'expense','交通','支付宝','城际车票',NULL,NULL),
  ('med','2026-11-12',-4700,'expense','医疗','支付宝','药品',NULL,NULL),
  ('phone','2026-11-10',-4500,'expense','通讯','支付宝','话费',NULL,NULL),
  ('uncat-null','2026-11-08',-1250,'expense',NULL,'微信','无分类标记',NULL,NULL),
  ('uncat-system','2026-11-06',-1000,'expense','未分类','微信','系统未分类',NULL,NULL),
  ('software','2026-11-04',-4000,'expense','订阅','银行卡','学习工具',NULL,NULL),
  ('rent','2026-11-01',-84560,'expense','居住','银行卡','十一月租住费用',NULL,NULL),
  ('oct-train','2026-10-31',-1250,'expense','交通','支付宝','地铁',NULL,NULL),
  ('oct-books','2026-10-30',-3800,'expense','日用','微信','二手教材',NULL,NULL),
  ('oct-income','2026-10-20',110000,'income','生活费','银行卡','生活费',NULL,NULL),
  ('oct-bus','2026-10-15',-8650,'expense','交通','支付宝','往返车票',NULL,NULL),
  ('aug','2026-08-12',-7650,'expense','饮食','微信','八月采购',NULL,NULL),
  ('jul','2026-07-12',-8980,'expense','饮食','微信','七月采购',NULL,NULL),
  ('jun-rent','2026-06-12',-36800,'expense','居住','银行卡','六月租住费用',NULL,NULL),
  ('jun-food','2026-06-10',-1180,'expense','饮食','微信','六月采购',NULL,NULL),
  ('may','2026-05-12',-1680,'expense','饮食','微信','五月采购',NULL,NULL),
  ('apr','2026-04-12',-6500,'expense','交通','支付宝','四月车票',NULL,NULL),
  ('mar','2026-03-12',-2180,'expense','饮食','微信','三月采购',NULL,NULL),
  ('feb','2026-02-12',-1360,'expense','饮食','微信','二月采购',NULL,NULL),
  ('jan','2026-01-12',-2600,'expense','饮食','微信','一月采购',NULL,NULL),
  ('25-jul','2025-07-10',-1900,'expense','饮食','微信','历史采购',NULL,NULL),
  ('25-apr','2025-04-12',-8800,'expense','交通','支付宝','历史车票',NULL,NULL),
  ('25-income','2025-03-05',50000,'income','生活费','银行卡','历史收入',NULL,NULL)
)
INSERT INTO txn(id,occurred_date,amount_cents,direction,category_id,account_id,note,transfer_group_id,deleted_at,created_at)
SELECT 'r6-'||sample.id,day,cents,direction,
  (SELECT id FROM category WHERE name=sample.category AND kind=sample.direction
     ORDER BY parent_id IS NULL DESC,sort,id LIMIT 1),
  (SELECT id FROM account WHERE account.name=sample.account AND archived_at IS NULL ORDER BY sort,id LIMIT 1),
  note,pair,deleted,day||'T04:00:00Z'
FROM sample;
