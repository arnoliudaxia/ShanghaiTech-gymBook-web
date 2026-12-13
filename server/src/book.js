/** Personal mutations are available only through an authenticated web session. */
console.error('命令行预约已禁用：请先通过网页个人登录；不会使用采集服务的 env 身份。')
process.exitCode = 1
