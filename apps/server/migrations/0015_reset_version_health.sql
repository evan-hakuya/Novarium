-- Custom SQL migration file, put your code below! --
-- 空章节不再计入作者公告（#212）：清掉已保存的健康度，书库列表读到时按新规则补算。
UPDATE `versions` SET `health` = NULL;
