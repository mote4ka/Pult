from uuid import uuid4

from django.conf import settings
from django.db import models


class Subscription(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    alias = models.CharField("Название профиля", max_length=48)
    provider = models.CharField("Сервис", max_length=64)
    plan = models.CharField("Тариф", max_length=48)
    renewal = models.DateField("Дата продления", null=True, blank=True)
    revision = models.PositiveIntegerField(default=1, editable=False)
    updated = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["provider", "alias"]
        constraints = [models.UniqueConstraint(fields=["owner", "provider", "alias"],
                                               name="one_alias_per_service")]
