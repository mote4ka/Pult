from django.contrib.auth.models import User
from django.test import Client, TestCase

from .models import Subscription


class Accounts(TestCase):
    def setUp(self):
        self.creds = dict(username="reader", password="Example-only-583!")
        self.user = User.objects.create_user(**self.creds)
        self.client.force_login(self.user)
        self.fields = dict(provider="ChatGPT", alias="Профиль-983", plan="Plus", renewal="2027-01-15")

    def test_register_login_logout(self):
        self.client.logout()
        self.assertRedirects(self.client.get("/"), "/login/?next=/")
        self.assertEqual(self.client.get("/signup/").status_code, 200)
        pwd = self.creds["password"]
        self.assertRedirects(self.client.post("/signup/", dict(username="writer", password1=pwd,
                                                              password2=pwd)), "/")
        self.assertRedirects(self.client.post("/logout/"), "/login/")
        self.assertRedirects(self.client.post("/login/", self.creds), "/")
        self.assertNotEqual(self.user.password, pwd)

    def test_three_profiles(self):
        for alias, plan in [("A", "Plus"), ("B", "Plus"), ("C", "Go")]:
            self.client.post("/", {**self.fields, "alias": alias, "plan": plan})
        self.assertEqual(Subscription.objects.count(), 3)
        response = self.client.post("/", {**self.fields, "alias": "C"})
        self.assertContains(response, "уже есть такой профиль")

    def test_isolation(self):
        item = Subscription.objects.create(owner=self.user, **self.fields)
        self.client.force_login(User.objects.create_user("other"))
        self.assertNotContains(self.client.get("/"), item.alias)
        for action in ("edit", "remove"):
            response = self.client.post(f"/{action}/{item.pk}/", dict(self.fields, revision=1))
            self.assertEqual(response.status_code, 404)
        self.assertTrue(Subscription.objects.filter(pk=item.pk).exists())

    def test_sync_and_conflicts(self):
        self.client.post("/", self.fields)
        pk = Subscription.objects.get().pk
        second = Client()
        second.force_login(self.user)
        self.assertContains(second.get("/"), "Профиль-983")
        edit, remove = f"/edit/{pk}/", f"/remove/{pk}/"
        self.assertContains(second.get(edit), "2027-01-15")
        self.client.post(edit, {**self.fields, "revision": 1, "plan": "Go"})
        self.assertContains(second.get("/"), "Go")
        self.assertEqual(second.post(edit, dict(self.fields, revision=1)).status_code, 409)
        self.assertEqual(second.post(remove, {"revision": 1}).status_code, 409)
        self.assertEqual(second.get(remove).status_code, 405)
        second.post(remove, {"revision": 2})
        self.assertFalse(Subscription.objects.exists())

    def test_preview(self):
        self.assertContains(self.client.get("/draft/"), "Манна небесная")
        self.client.logout()
        self.assertEqual(self.client.get("/draft/").status_code, 302)

    def test_csrf(self):
        second = Client(enforce_csrf_checks=True)
        second.force_login(self.user)
        self.assertEqual(second.post("/", self.fields).status_code, 403)
