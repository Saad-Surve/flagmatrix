# Run inside the Flagsmith image: python manage.py shell < admin_token.py
# Idempotently ensures the FlagMatrix demo admin exists and prints its API token.
import os
from django.contrib.auth import get_user_model
from rest_framework.authtoken.models import Token

User = get_user_model()
email = os.environ.get("FLAGMATRIX_ADMIN_EMAIL", "admin@flagmatrix.local")
password = os.environ.get("FLAGMATRIX_ADMIN_PASSWORD", "flagmatrix-demo")
user = User.objects.filter(email=email).first()
if user is None:
    user = User.objects.create_superuser(email=email, password=password, first_name="FlagMatrix", last_name="Admin")
token, _ = Token.objects.get_or_create(user=user)
print("FLAGMATRIX_ADMIN_TOKEN=" + token.key)
