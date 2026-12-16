// 酷狗热门搜索
module.exports = (params, useAxios) => {
  return useAxios({
    url: '/api/v3/search/hot_tab',
    method: 'GET',
    params: {
      navid: 1,
      plat: 2,
    },
    encryptType: 'android',
    cookie: params?.cookie || {},
    headers: { 'x-router': 'msearch.kugou.com' },
  })
}
