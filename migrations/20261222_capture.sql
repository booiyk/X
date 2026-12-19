select hdv_internal.capture_store();
select cron.schedule('x-store-daily','0 19 * * *','select hdv_internal.capture_store()');
