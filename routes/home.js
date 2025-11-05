module.exports = function (router) {

    var homeRoute = router.route('/');

    homeRoute.get(function (req, res) {
        var connectionString = process.env.MONGODB_URI;
        res.json({ message: 'My connection string is ' + connectionString });
    });

    return router;
}
