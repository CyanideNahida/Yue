const errors:Record<string,string>={
    PACK_INVALID:'换机包未能通过检查或保存失败，请检查文件是否完整、磁盘空间是否足够。请保留原文件。',
    ABORTED:'已停止生成',INVALID_QQ_ID:'请检查 QQ 号码和白名单，多个号码用逗号隔开。',
    SELECT_BOT_UIN:'请先填写并保存机器人 QQ 号，再自动识别。',
    INVALID_QQNT_PATH:'请填写带盘符的本地 .exe 路径，或留空。',
    OWNER_QQ_BOUND:'主人 QQ 已绑定当前记忆库，为保护隐私不能直接改成其他号码。',
    KEY_ORIGIN_CHANGED:'服务地址已更换，请重新输入或清除原有接口密钥。',
    DENIED:'当前状态不允许此操作，请刷新后重试。',ACCESS_DENIED:'没有权限访问这项内容。',
    RETRY_DENIED:'当前消息不能重发，请先检查送达状态。',CONTEXT_OVERFLOW:'对话过长，请先整理记忆或缩短消息。',
    PRIVATE_LOCKED:'请先解锁私人日记。',WRITER_BUSY:'正在保存其他内容，请稍后再试。',
    ENCRYPTION_UNAVAILABLE:'系统加密暂不可用，无法保存密钥或令牌。请恢复系统加密后重试。',
    SECRET_LOCKED:'无法解锁密钥，请使用原来的系统账户。',INVALID_CARD:'找不到这张记忆卡。',
    INVALID_SLOT:'请选择有效的图片位置。',INVALID_LIMIT:'请检查数量范围。',
    INVALID_SOURCE:'请选择有效的导入目录。',INVALID_RESPONSE:'模型返回的数据格式不正确，请检查服务设置。',
    INVALID_IMAGE:'文件头无法识别，请选择 PNG、JPEG、GIF、WebP、BMP 或 AVIF 图片。',
    MEDIA_IO:'图片读写失败，请检查文件权限、云端下载状态与磁盘空间。',
    LOGIN_SETTING_FAILED:'设置开机自启失败，请检查系统安全软件是否拦截',INVALID_URL:'服务地址格式不正确',
    INVALID_CONFIG:'请检查数字范围或配置选项',INVALID_QQ_URL:'QQ 连接地址须为本机 HTTP 或 WS 地址',
    INVALID_QQ_CONFIG:'请检查 QQ 端口和等待时间',AUTH:'密钥无效或无权使用该模型',RATE_LIMIT:'请求太频繁，请稍后重试',
    BAD_REQUEST:'服务商未接受请求，请核对模型名和思考档位',UPSTREAM:'模型服务暂时不可用',INVALID_PROVIDER:'请选择有效的服务商'
}
export function ipcCode(error:unknown){
    const value=error instanceof Error?error.message:''
    if(/^CONTEXT_OVERFLOW_\d+$/.test(value)) return 'CONTEXT_OVERFLOW'
    if(value==='CLOSING'||Object.hasOwn(errors,value)) return value
    return /^INVALID_[A-Z_]+$/.test(value)?'INVALID_CONFIG':'OPERATION_FAILED'
}

export function ipcMessage(e:unknown){
    const code=String(e).match(/(?:^|\s)([A-Z_]+)$/)?.[1]??''
    if(code==='CLOSING') return
    return errors[code]??'操作未完成，请稍后重试。'
}
